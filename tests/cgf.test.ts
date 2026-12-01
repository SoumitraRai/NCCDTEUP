import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { db } from "../src/server/db";
import { actorById } from "../src/server/authorization";
import { createCodeHead, headLedger, moveFunds } from "../src/modules/funds/ledger";
import { archiveCgf, cancelCgf, cgfForFiles, cgfInbox, cgfOptions, createCgfDraft, decideCgf, deleteCgfDraft, editCgfDraft, getCgf, listCgf, resubmitCgf, submitCgf } from "../src/modules/funds/cgf";
import { uploadIntent } from "../src/server/storage";
import { istDate, resolveTrainingYear } from "../src/modules/platform/training-year";
// CGF training-fund demands. Seeded: ao, co (unit-1), co2 (unit-2), group
// (Gp Cdr group-1), dir (Director), admin (DDG), adg (ADG). Ledger rows are
// append-only; cleanup lifts the trigger for this test's heads only.
const run = crypto.randomUUID().slice(0, 8);
let head = "";
let publicHead = "";
let start = "";
let end = "";
const created: string[] = [];
const as = (id: string) => actorById(id);
const key = () => crypto.randomUUID();
const items = [
  { category: "Training aids", item: "Map reading kits", quantity: 4, amount: 20000, justification: "One per platoon" },
  { category: "Stationery", item: "Registers", quantity: 10, amount: 5000 },
];
const form = (extra: object = {}) => ({ codeHeadId: head, event: `Map reading capsule ${run}`, cadets: 120, start, end, purpose: "Map reading practice for the B certificate batch", lines: items, ...extra });
const draft = async (by = "ao", extra: object = {}) => {
  const d = await createCgfDraft(await as(by), { unitId: "unit-1", ...form(extra), idempotencyKey: key() });
  if (!created.includes(d.id)) created.push(d.id);
  return d;
};
const version = async (id: string) => (await db.cgfDemand.findUniqueOrThrow({ where: { id } })).version;
// A Statement of Case as the scanned upload leaves it.
const attach = (id: string, purpose = "SOC") => db.attachment.create({ data: { ownerId: "ao", institutionId: "", resourceType: "cgf", resourceId: id, objectKey: `test/${run}/${crypto.randomUUID()}`, declaredType: "application/pdf", purpose, size: 100, status: "CLEAN" } });
const submit = async (id: string, by = "ao", extra: object = {}) => submitCgf(await as(by), id, { version: await version(id), ...extra });
const decideAs = async (by: string, id: string, decision: string, extra: object = {}) => decideCgf(await as(by), id, { decision, remarks: decision === "APPROVE" || decision === "RECOMMEND" ? "" : "See remarks", version: await version(id), ...extra });
const available = async () => Number((await headLedger(await as("admin"), head)).balance.available);
const sent = async (extra: object = {}) => {
  const d = await draft("ao", extra);
  await attach(d.id);
  await submit(d.id);
  return d;
};
beforeAll(async () => {
  const { year } = await resolveTrainingYear();
  start = istDate();
  end = new Date(Math.min(Date.parse(`${start}T00:00:00Z`) + 2 * 86_400_000, year.endsOn.getTime())).toISOString().slice(0, 10);
  head = (await createCodeHead(await as("admin"), { code: `CGF-${run}`, name: "Test CGF", kind: "CGF" })).id;
  publicHead = (await createCodeHead(await as("admin"), { code: `PF-${run}`, name: "Test public fund" })).id;
  await moveFunds(await as("admin"), head, { kind: "ALLOT", amount: "500000", note: "Test allotment" });
});
afterAll(async () => {
  await db.approvalRequest.deleteMany({ where: { workflow: "CGF", resourceId: { in: created } } });
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.ledgerEntry.deleteMany({ where: { codeHeadId: { in: [head, publicHead] } } });
  });
  await db.attachment.deleteMany({ where: { objectKey: { startsWith: `test/${run}/` } } });
  await db.attachment.deleteMany({ where: { resourceType: "cgf", resourceId: { in: created } } });
  await db.cgfDemand.deleteMany({ where: { codeHeadId: head } });
  await db.auditEvent.deleteMany({ where: { resourceId: { in: [...created, head, publicHead] } } });
  await db.codeHead.deleteMany({ where: { id: { in: [head, publicHead] } } });
  await db.$disconnect();
});
describe("CGF demands", () => {
  it("a draft is the raiser's own until submitted with its Statement of Case; the Gp Cdr recommends and the DDG sanctions less", async () => {
    const d = await draft();
    expect(d.status).toBe("DRAFT");
    expect(await available()).toBe(50000000);
    await expect(getCgf(await as("co"), d.id)).rejects.toMatchObject({ status: 404 });
    await expect(getCgf(await as("group"), d.id)).rejects.toMatchObject({ status: 404 });
    expect((await listCgf(await as("ao"), { queue: "drafts" })).rows.map((r) => r.id)).toContain(d.id);
    await editCgfDraft(await as("ao"), d.id, { ...form({ cadets: 150 }), version: await version(d.id) });
    await expect(editCgfDraft(await as("co"), d.id, { ...form(), version: await version(d.id) })).rejects.toMatchObject({ status: 404 });
    await expect(submit(d.id)).rejects.toThrow("Attach the Statement of Case before submitting.");
    await attach(d.id);
    await submit(d.id);
    expect(await available()).toBe(50000000 - 2500000);
    const row = await getCgf(await as("co"), d.id);
    expect([row.status, row.cadets, row.demandedPaise, row.lines[0].amountPaise, row.canEdit]).toEqual(["PENDING", 150, "2500000", "2000000", false]);
    // The Cdr R is the Gp Cdr's to add while it waits at their step.
    expect((await getCgf(await as("group"), d.id)).canUpload).toEqual({ soc: false, cdrR: true, noting: false });
    await expect(cgfForFiles(await as("ao"), d.id, true, "SOC")).rejects.toMatchObject({ status: 403 });
    await expect(cgfForFiles(await as("admin"), d.id, true, "NOTING")).rejects.toMatchObject({ status: 403 });
    await cgfForFiles(await as("group"), d.id, true, "CDR_R");
    expect((await cgfInbox(await as("group"))).map((r) => r.id)).toContain(d.id);
    await decideAs("group", d.id, "RECOMMEND");
    await cgfForFiles(await as("admin"), d.id, true, "NOTING");
    await expect(decideAs("adg", d.id, "APPROVE")).rejects.toThrow();
    await expect(decideAs("admin", d.id, "APPROVE", { sanctioned: "26000" })).rejects.toThrow("Sanction an amount above zero and up to the amount demanded.");
    await decideAs("admin", d.id, "APPROVE", { sanctioned: "20000" });
    expect(await available()).toBe(50000000 - 2000000);
    const ledger = await headLedger(await as("dir"), head);
    expect(ledger.balance).toMatchObject({ committed: "0", sanctioned: "2000000" });
    expect(ledger.entries[0]).toMatchObject({ kind: "SANCTION", demand: `Map reading capsule ${run}` });
    expect((await getCgf(await as("dir"), d.id)).sanctionedPaise).toBe("2000000");
  });
  it("drafts are deleted by the raiser only; nothing else is", async () => {
    const d = await draft();
    const file = await attach(d.id);
    await expect(deleteCgfDraft(await as("co"), d.id, { version: await version(d.id) })).rejects.toMatchObject({ status: 404 });
    await deleteCgfDraft(await as("ao"), d.id, { version: await version(d.id) });
    expect(await db.cgfDemand.findUnique({ where: { id: d.id } })).toBeNull();
    expect((await db.attachment.findUniqueOrThrow({ where: { id: file.id } })).status).toBe("REJECTED");
    const s = await sent({ event: `Delete me ${run}` });
    await expect(deleteCgfDraft(await as("ao"), s.id, { version: await version(s.id) })).rejects.toThrow("Only a draft can be deleted.");
    await cancelCgf(await as("ao"), s.id, { version: await version(s.id) });
  });
  it("the head, unit and dates are checked; a submission must fit the balance", async () => {
    await expect(draft("ao", { codeHeadId: publicHead })).rejects.toThrow("Choose a CGF code head of your directorate.");
    await expect(createCgfDraft(await as("co2"), { unitId: "unit-1", ...form(), idempotencyKey: key() })).rejects.toThrow("Raise a CGF demand from your own unit.");
    await expect(draft("ao", { end: "2000-01-01" })).rejects.toThrow("The event must end on or after its start.");
    const big = await draft("ao", { event: `Too much ${run}`, lines: [{ category: "Hire", item: "Buses", quantity: 1, amount: 600000 }] });
    await attach(big.id);
    await expect(submit(big.id)).rejects.toThrow(/^Only ₹[\d,]+ is available in this code head\.$/);
    expect((await db.cgfDemand.findUniqueOrThrow({ where: { id: big.id } })).status).toBe("DRAFT");
  });
  it("the same key drafts once; another open demand for the same event and dates needs confirming", async () => {
    const k = key();
    const first = await createCgfDraft(await as("ao"), { unitId: "unit-1", ...form({ event: `Twin ${run}` }), idempotencyKey: k });
    created.push(first.id);
    const again = await createCgfDraft(await as("ao"), { unitId: "unit-1", ...form({ event: `Twin ${run}` }), idempotencyKey: k });
    expect([again.id, again.replayed]).toEqual([first.id, true]);
    await expect(createCgfDraft(await as("co"), { unitId: "unit-1", ...form(), idempotencyKey: k })).rejects.toThrow("This submission key was already used.");
    await attach(first.id);
    await submit(first.id);
    const twin = await draft("ao", { event: `TWIN ${run}` });
    await attach(twin.id);
    await expect(submit(twin.id)).rejects.toThrow("This looks like a duplicate of another demand for this event.");
    await submit(twin.id, "ao", { confirmDuplicate: true });
    for (const id of [first.id, twin.id]) await cancelCgf(await as("ao"), id, { version: await version(id) });
  });
  it("return frees the money and sending again holds it again as a new round; rejection frees it", async () => {
    const before = await available();
    const d = await sent({ event: `Returned ${run}` });
    await decideAs("group", d.id, "RETURN");
    expect(await available()).toBe(before);
    expect((await getCgf(await as("ao"), d.id)).canUpload.soc).toBe(true);
    await resubmitCgf(await as("ao"), d.id, { ...form({ event: `Returned ${run}`, lines: [items[0]] }), version: await version(d.id) });
    expect(await available()).toBe(before - 2000000);
    const rounds = await db.cgfSubmission.findMany({ where: { demandId: d.id }, orderBy: { cycle: "asc" } });
    expect(rounds.map((r) => (r.snapshot as { demandedPaise: string }).demandedPaise)).toEqual(["2500000", "2000000"]);
    await decideAs("group", d.id, "RECOMMEND");
    await decideAs("admin", d.id, "REJECT");
    expect(await available()).toBe(before);
    expect((await getCgf(await as("ao"), d.id)).status).toBe("REJECTED");
  });
  it("directorate officers archive disposed demands; lists then hide them except under Archived", async () => {
    const d = await sent({ event: `Archive ${run}` });
    await expect(archiveCgf(await as("dir"), d.id, { version: await version(d.id) })).rejects.toThrow("Only a disposed demand can be archived.");
    await cancelCgf(await as("ao"), d.id, { version: await version(d.id) });
    await expect(archiveCgf(await as("group"), d.id, { version: await version(d.id) })).rejects.toThrow("Only directorate officers archive CGF demands.");
    expect((await getCgf(await as("dir"), d.id)).canArchive).toBe(true);
    await archiveCgf(await as("dir"), d.id, { version: await version(d.id) });
    const disposed = await listCgf(await as("dir"), { queue: "disposed" });
    const archived = await listCgf(await as("dir"), { queue: "archived" });
    expect(disposed.rows.map((r) => r.id)).not.toContain(d.id);
    expect(archived.rows.map((r) => r.id)).toContain(d.id);
    expect(archived.tiles.archived).toBeGreaterThanOrEqual(1);
  });
  it("only officers over the unit see a demand; CGF documents go only to CGF demands", async () => {
    const d = await sent({ event: `Scope ${run}` });
    for (const by of ["co", "group", "dir"]) expect((await getCgf(await as(by), d.id)).id).toBe(d.id);
    await expect(getCgf(await as("co2"), d.id)).rejects.toMatchObject({ status: 404 });
    expect((await listCgf(await as("cadet"), { queue: "process" })).rows).toEqual([]);
    await expect(uploadIntent(await as("ao"), { institutionId: "", resourceType: "cgf", resourceId: d.id, declaredType: "application/pdf", size: 100, purpose: "DOCUMENT" })).rejects.toThrow("This document type does not belong here.");
    await expect(uploadIntent(await as("ao"), { institutionId: "", resourceType: "fund", resourceId: d.id, declaredType: "application/pdf", size: 100, purpose: "SOC" })).rejects.toThrow("This document type does not belong here.");
    const options = await cgfOptions(await as("ao"));
    expect(options.units.map((u) => u.id)).toEqual(["unit-1"]);
    expect(options.heads.map((h) => h.id)).toContain(head);
    expect(options.heads.map((h) => h.id)).not.toContain(publicHead);
    await cancelCgf(await as("ao"), d.id, { version: await version(d.id) });
  });
});
