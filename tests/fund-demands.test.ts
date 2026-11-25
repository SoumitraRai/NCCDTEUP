import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { db } from "../src/server/db";
import { actorById } from "../src/server/authorization";
import { createCodeHead, headLedger, moveFunds } from "../src/modules/funds/ledger";
import { cancelDemand, createDemand, decideDemand, demandOptions, fundInbox, getDemand, listDemands, resubmitDemand } from "../src/modules/funds/demands";
// Public fund demands. Seeded: ao, co (unit-1), co2 (unit-2), group (Gp Cdr
// group-1), group2, dir (Director), admin (DDG), adg (ADG). An AD Adm is
// made here. Ledger rows are append-only; cleanup lifts the trigger for
// this test's head only.
const run = crypto.randomUUID().slice(0, 8);
const adadm = `tfa-${run}`;
let head = "";
const created: string[] = [];
const as = (id: string) => actorById(id);
const key = () => crypto.randomUUID();
const items = [
  { particulars: "Drill rifles (dummy)", accountingUnit: "Nos", quantity: 10, rate: 1500 },
  { particulars: "Map reading kits", accountingUnit: "Set", quantity: 2, rate: 20000 },
];
const raise = async (by = "ao", extra: object = {}) => {
  const d = await createDemand(await as(by), { codeHeadId: head, formation: { level: "UNIT", id: "unit-1" }, cfa: "ADG", purpose: `Training aids ${run} ${created.length}`, lines: items, idempotencyKey: key(), ...extra });
  if (!created.includes(d.id)) created.push(d.id);
  return d;
};
const version = async (id: string) => (await db.publicFundDemand.findUniqueOrThrow({ where: { id } })).version;
const decideAs = async (by: string, id: string, decision: string, extra: object = {}) => decideDemand(await as(by), id, { decision, remarks: decision === "APPROVE" || decision === "RECOMMEND" ? "" : "See remarks", version: await version(id), ...extra });
const available = async () => Number((await headLedger(await as("admin"), head)).balance.available);
beforeAll(async () => {
  await db.user.create({ data: { id: adadm, name: adadm, email: `${adadm}@example.test` } });
  await db.roleAssignment.create({ data: { userId: adadm, role: "DTE_STAFF", appointmentCode: "AD_ADM", level: "DIRECTORATE", directorateId: "dte-up" } });
  head = (await createCodeHead(await as("admin"), { code: `PF-${run}`, name: "Test public fund" })).id;
  await moveFunds(await as("admin"), head, { kind: "ALLOT", amount: "300000", note: "Test allotment" });
});
afterAll(async () => {
  await db.approvalRequest.deleteMany({ where: { workflow: "PUBLIC_FUND", resourceId: { in: created } } });
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.ledgerEntry.deleteMany({ where: { codeHeadId: head } });
  });
  await db.publicFundDemand.deleteMany({ where: { codeHeadId: head } });
  await db.auditEvent.deleteMany({ where: { resourceId: { in: [...created, head] } } });
  await db.codeHead.deleteMany({ where: { id: head } });
  await db.roleAssignment.deleteMany({ where: { userId: adadm } });
  await db.user.deleteMany({ where: { id: adadm } });
  await db.$disconnect();
});
describe("public fund demands", () => {
  it("an AO's demand holds its total, walks the whole chain and the ADG sanctions less", async () => {
    const d = await raise();
    expect(await available()).toBe(30000000 - 5500000);
    const row = await getDemand(await as("ao"), d.id);
    expect([row.demandedPaise, row.lines[0].amountPaise, row.stageIndex]).toEqual(["5500000", "1500000", 0]);
    for (const by of ["co", "group", adadm, "dir", "admin"]) {
      expect((await fundInbox(await as(by))).map((r) => r.id)).toContain(d.id);
      await decideAs(by, d.id, "RECOMMEND");
    }
    await expect(decideAs("adg", d.id, "APPROVE", { sanctioned: "60000" })).rejects.toThrow("Sanction an amount above zero and up to the amount demanded.");
    await decideAs("adg", d.id, "APPROVE", { sanctioned: "50000" });
    expect(await available()).toBe(30000000 - 5000000);
    const ledger = await headLedger(await as("dir"), head);
    expect(ledger.balance).toMatchObject({ committed: "0", sanctioned: "5000000" });
    expect((await getDemand(await as("dir"), d.id)).sanctionedPaise).toBe("5000000");
  });
  it("a demand must fit the available balance", async () => {
    await expect(raise("ao", { lines: [{ particulars: "Too much", accountingUnit: "Nos", quantity: 1, rate: 260000 }] })).rejects.toThrow("Only ₹2,50,000 is available in this code head.");
  });
  it("the same key files once; a look-alike open demand needs confirming", async () => {
    const before = await available();
    const k = key();
    const first = await raise("ao", { idempotencyKey: k, purpose: `Twin ${run}` });
    const again = await raise("ao", { idempotencyKey: k, purpose: `Twin ${run}` });
    expect([again.id, again.replayed]).toEqual([first.id, true]);
    await expect(raise("co", { idempotencyKey: k })).rejects.toThrow("This submission key was already used.");
    expect(await available()).toBe(before - 5500000);
    await expect(raise("ao", { purpose: `Twin ${run}` })).rejects.toThrow("This looks like a duplicate of an open demand.");
    await cancelDemand(await as("ao"), first.id, { version: await version(first.id) });
    expect(await available()).toBe(before);
  });
  it("return frees the money, sending again holds it again; rejection frees it", async () => {
    const before = await available();
    const d = await raise();
    await decideAs("co", d.id, "RETURN");
    expect(await available()).toBe(before);
    await expect(resubmitDemand(await as("co"), d.id, { cfa: "ADG", purpose: "x x x x x", lines: items, version: await version(d.id) })).rejects.toMatchObject({ status: 403 });
    await resubmitDemand(await as("ao"), d.id, { cfa: "DDG", purpose: `Training aids again ${run}`, lines: items.slice(1), version: await version(d.id) });
    expect(await available()).toBe(before - 4000000);
    const after = await getDemand(await as("ao"), d.id);
    expect([after.status, after.demandedPaise, after.rounds.length, after.cfa]).toEqual(["PENDING", "4000000", 2, "DDG"]);
    // Only the sanctioning step (ADG) may reject.
    for (const by of ["co", "group", adadm, "dir", "admin"]) await decideAs(by, d.id, "RECOMMEND");
    await decideAs("adg", d.id, "REJECT");
    expect(await available()).toBe(before);
  });
  it("starts above the raiser: a CO at the Gp Cdr, a Gp Cdr's group demand at AD Adm", async () => {
    const byCo = await raise("co");
    expect((await getDemand(await as("co"), byCo.id)).stageIndex).toBe(1);
    await expect(decideAs("co", byCo.id, "RECOMMEND")).rejects.toMatchObject({ status: 403 });
    const byGp = await raise("group", { formation: { level: "GROUP", id: "group-1" }, purpose: `Group stores ${run}` });
    expect((await getDemand(await as("group"), byGp.id)).stageIndex).toBe(2);
    expect((await fundInbox(await as(adadm))).map((r) => r.id)).toContain(byGp.id);
    for (const id of [byCo.id, byGp.id]) await cancelDemand(await as(id === byCo.id ? "co" : "group"), id, { version: await version(id) });
  });
  it("raised only from one's own formation; seen by the raiser's chain and the directorate", async () => {
    await expect(raise("co2")).rejects.toThrow("Raise a demand from your own unit or group.");
    const before = await available();
    const d = await raise();
    for (const id of ["ao", "co", "group", "dir", "admin"]) expect((await listDemands(await as(id), { queue: "process" })).rows.map((r) => r.id)).toContain(d.id);
    for (const id of ["co2", "group2"]) await expect(getDemand(await as(id), d.id)).rejects.toMatchObject({ status: 404 });
    const opts = await demandOptions(await as("ao"));
    expect(opts.heads.find((h) => h.id === head)?.availablePaise).toBe(String(before - 5500000));
    await cancelDemand(await as("ao"), d.id, { version: await version(d.id) });
  });
});
