// Synthetic code heads, allotments and public fund demands, made through
// the real services so each carries a genuine ledger and approval history.
import { db } from "../src/server/db";
import { actorById } from "../src/server/authorization";
import { createCodeHead, moveFunds } from "../src/modules/funds/ledger";
import { createDemand, decideDemand } from "../src/modules/funds/demands";
const marker = "Synthetic seed demand";
// Officers the fund chain needs beyond the TD seed: AD Adm and the Accounts Officer.
const officers = [
  ["adadm", "Demo AD ADM", "AD_ADM"],
  ["accts", "Demo ACCOUNTS", "ACCT_OFFR"],
] as const;
export async function seedFunds(password: string) {
  for (const [id, name, appointmentCode] of officers) {
    await db.user.upsert({ where: { id }, create: { id, name, email: `${id}@sampark.test`, emailVerified: true }, update: {} });
    await db.account.upsert({ where: { id: `account-${id}` }, create: { id: `account-${id}`, accountId: id, providerId: "credential", userId: id, password }, update: {} });
    await db.roleAssignment.upsert({ where: { id: `role-${id}` }, create: { id: `role-${id}`, userId: id, role: "DTE_STAFF", appointmentCode, level: "DIRECTORATE", directorateId: "dte-up" }, update: {} });
  }
  if (await db.publicFundDemand.count({ where: { purpose: { startsWith: marker } } })) return;
  const as = actorById;
  const head = async (code: string, name: string, allot: string) => {
    const existing = await db.codeHead.findUnique({ where: { directorateId_code: { directorateId: "dte-up", code } } });
    const id = existing?.id ?? (await createCodeHead(await as("accts"), { code, name })).id;
    if (!existing) await moveFunds(await as("accts"), id, { kind: "ALLOT", amount: allot, note: "Synthetic allotment, not an NCC figure" });
    return id;
  };
  const aids = await head("PF-01", "Training aids and equipment", "800000");
  const welfare = await head("PF-02", "Cadet welfare and sports", "300000");
  const version = async (id: string) => (await db.publicFundDemand.findUniqueOrThrow({ where: { id } })).version;
  const decide = async (by: string, id: string, decision: string, extra: object = {}) => decideDemand(await as(by), id, { decision, remarks: "", version: await version(id), ...extra });
  const raise = async (by: string, codeHeadId: string, purpose: string, lines: { particulars: string; accountingUnit: string; quantity: number; rate: number }[], formation = { level: "UNIT", id: "unit-1" }) =>
    createDemand(await as(by), { codeHeadId, formation, cfa: "ADG", purpose: `${marker}: ${purpose}`, lines, idempotencyKey: crypto.randomUUID() });
  // Waiting at the CO.
  await raise("ao", aids, "map reading kits for the unit", [{ particulars: "Map reading kit", accountingUnit: "Set", quantity: 6, rate: 4500 }, { particulars: "Prismatic compass", accountingUnit: "Nos", quantity: 12, rate: 1800 }]);
  // The CO's own demand, recommended by the Gp Cdr and AD Adm, now with the Director.
  const sports = await raise("co", welfare, "sports kit for the annual inter-unit meet", [{ particulars: "Football", accountingUnit: "Nos", quantity: 20, rate: 900 }, { particulars: "Volleyball net", accountingUnit: "Nos", quantity: 4, rate: 2500 }]);
  await decide("group", sports.id, "RECOMMEND");
  await decide("adadm", sports.id, "RECOMMEND");
  // Sanctioned for less than demanded after the full chain.
  const drill = await raise("ao", aids, "dummy drill rifles", [{ particulars: "Dummy drill rifle", accountingUnit: "Nos", quantity: 30, rate: 2200 }]);
  for (const by of ["co", "group", "adadm", "dir", "admin"]) await decide(by, drill.id, "RECOMMEND");
  await decide("adg", drill.id, "APPROVE", { sanctioned: "60000" });
  // Raised by unit 2, returned by its Gp Cdr for a quotation.
  const returned = await raise("co2", welfare, "first-aid boxes", [{ particulars: "First-aid box", accountingUnit: "Nos", quantity: 15, rate: 1200 }], { level: "UNIT", id: "unit-2" });
  await decideDemand(await as("group2"), returned.id, { decision: "RETURN", remarks: "Attach the quotation.", version: await version(returned.id) });
}
