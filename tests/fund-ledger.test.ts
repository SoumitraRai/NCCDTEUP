import { afterAll, describe, it, expect } from "vitest";
import { db } from "../src/server/db";
import { actorById } from "../src/server/authorization";
import { balanceOf, createCodeHead, headLedger, listCodeHeads, moveFunds } from "../src/modules/funds/ledger";
// Code-head ledger. Seeded: admin (DDG, ADMIN), dir (Director, DTE_STAFF),
// co (unit-1). Entries are append-only; cleanup lifts the trigger for this
// test's own rows only.
const run = crypto.randomUUID().slice(0, 8);
const heads: string[] = [];
const as = (id: string) => actorById(id);
afterAll(async () => {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
    await tx.ledgerEntry.deleteMany({ where: { codeHeadId: { in: heads } } });
  });
  await db.auditEvent.deleteMany({ where: { resourceId: { in: heads } } });
  await db.codeHead.deleteMany({ where: { id: { in: heads } } });
  await db.$disconnect();
});
describe("code-head ledger", () => {
  it("derives the balance from entries", () => {
    const e = (kind: string, rupees: number) => ({ kind, amountPaise: BigInt(rupees * 100) });
    expect(balanceOf([e("ALLOT", 1000), e("WITHDRAW", 100), e("COMMIT", 300), e("RELEASE", 300), e("SANCTION", 250), e("COMMIT", 200)])).toEqual({
      allotted: 100000n, withdrawn: 10000n, committed: 20000n, sanctioned: 25000n, available: 45000n,
    });
  });
  it("keepers create heads, allot and withdraw; never below zero; others only read", async () => {
    const h = await createCodeHead(await as("admin"), { code: `T-${run}`, name: "Test training aids" });
    heads.push(h.id);
    await expect(createCodeHead(await as("admin"), { code: `T-${run}`, name: "Again" })).rejects.toMatchObject({ status: 409 });
    await expect(createCodeHead(await as("dir"), { code: `U-${run}`, name: "Not mine" })).rejects.toMatchObject({ status: 403 });
    await moveFunds(await as("admin"), h.id, { kind: "ALLOT", amount: "150000", note: "First allotment from DG NCC" });
    const after = await moveFunds(await as("admin"), h.id, { kind: "WITHDRAW", amount: "20000.50", note: "Surrendered" });
    expect(after.balance.available).toBe("12999950");
    await expect(moveFunds(await as("admin"), h.id, { kind: "WITHDRAW", amount: "200000", note: "Too much" })).rejects.toThrow("Only ₹1,29,999.50 is available in this code head.");
    await expect(moveFunds(await as("co"), h.id, { kind: "ALLOT", amount: "1", note: "Not a keeper" })).rejects.toMatchObject({ status: 403 });
    const list = await listCodeHeads(await as("co"));
    expect(list.heads.find((x) => x.id === h.id)).toMatchObject({ allotted: "15000000", withdrawn: "2000050", available: "12999950", canKeep: false });
    expect((await listCodeHeads(await as("cadet"))).heads).toEqual([]);
    const ledger = await headLedger(await as("dir"), h.id);
    expect(ledger.entries.map((e) => e.kind)).toEqual(["WITHDRAW", "ALLOT"]);
    expect(ledger.entries[1]).toMatchObject({ note: "First allotment from DG NCC", by: "Demo ADMIN" });
  });
  it("keepers create CGF heads; no other kind is stored", async () => {
    const h = await createCodeHead(await as("admin"), { code: `C-${run}`, name: "Test CGF", kind: "CGF" });
    heads.push(h.id);
    expect((await listCodeHeads(await as("dir"))).heads.find((x) => x.id === h.id)).toMatchObject({ kind: "CGF" });
    await expect(createCodeHead(await as("admin"), { code: `D-${run}`, name: "Other", kind: "OTHER" })).rejects.toThrow();
    await expect(db.codeHead.update({ where: { id: h.id }, data: { kind: "OTHER" } })).rejects.toThrow();
  });
  it("entries cannot be changed or removed", async () => {
    const id = (await db.ledgerEntry.findFirstOrThrow({ where: { codeHeadId: heads[0] } })).id;
    await expect(db.ledgerEntry.update({ where: { id }, data: { note: "edited" } })).rejects.toThrow();
    await expect(db.ledgerEntry.delete({ where: { id } })).rejects.toThrow();
  });
});
