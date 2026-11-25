import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/server/db";
import { AppError, type Actor, type Assignment } from "@/server/authorization";
import { audit } from "@/modules/audit";
import { cancelRequest, decide, openRequest, pendingWhere, timeline, type Chain } from "@/modules/approvals/engine";
import { terms } from "@/modules/platform/query";
import { resolveTrainingYear } from "@/modules/platform/training-year";
import { balance, post } from "./ledger";
// Public fund demands (docs/superpowers/specs/2026-11-25-funds-design.md).
type Tx = Prisma.TransactionClient;
const WORKFLOW = "PUBLIC_FUND";
const serializable = { isolationLevel: "Serializable" as const };
// Competent financial authority, recorded with the demand (provisional list).
export const CFAS = ["GP_CDR", "DDG", "ADG"] as const;
const GROUP_ROLES = ["GROUP", "GROUP_STAFF"];
const unitPost = (a: Assignment, unitId: string) => a.role === "CO" && a.level === "UNIT" && a.anchor.unitId === unitId;
const groupPost = (a: Assignment, groupId: string) => GROUP_ROLES.includes(a.role) && a.level === "GROUP" && a.anchor.groupId === groupId;
// Who sees a demand: its raiser, and officers whose post covers its unit,
// group or directorate (the whole directorate sees every demand).
export function fundScope(actor: Actor): Prisma.PublicFundDemandWhereInput {
  const or: Prisma.PublicFundDemandWhereInput[] = [{ createdById: actor.id }];
  for (const a of actor.assignments) {
    const { unitId, groupId, directorateId } = a.anchor;
    if ((a.role === "ADMIN" || a.role === "DTE_STAFF") && directorateId) or.push({ directorateId });
    else if (GROUP_ROLES.includes(a.role) && groupId) or.push({ groupId });
    else if (a.role === "CO" && a.level === "UNIT" && unitId) or.push({ unitId });
  }
  return { OR: or };
}
const line = z
  .object({
    particulars: z.string().trim().min(2, "Describe each item.").max(200, "Keep each item under 200 characters."),
    accountingUnit: z.string().trim().min(1, "Enter the accounting unit, e.g. Nos.").max(30, "Keep the accounting unit under 30 characters."),
    quantity: z.coerce.number({ error: "Enter the quantity." }).int("Enter a whole quantity.").min(1, "Quantity must be at least 1.").max(100000, "Quantity must be at most 100000."),
    // Whole rupees, as in the legacy form ("nearest rupee").
    rate: z.coerce.number({ error: "Enter the rate." }).int("Enter the rate in whole rupees.").min(1, "Rate must be at least ₹1.").max(100000000, "Rate is too large."),
  })
  .strict();
const fields = {
  cfa: z.enum(CFAS, { error: "Choose the competent financial authority." }),
  purpose: z.string().trim().min(5, "Describe the purpose.").max(500, "Keep the purpose under 500 characters."),
  sanctioningHq: z.string().trim().max(120, "Keep the sanctioning HQ under 120 characters.").default(""),
  lines: z.array(line).min(1, "Add at least one item.").max(50, "At most 50 items."),
};
const createInput = z
  .object({
    codeHeadId: z.string().min(1, "Choose the code head.").max(40),
    formation: z.object({ level: z.enum(["UNIT", "GROUP"]), id: z.string().min(1).max(40) }).strict(),
    ...fields,
    idempotencyKey: z.string().min(8).max(64),
    confirmDuplicate: z.boolean().default(false),
  })
  .strict();
const resubmitInput = z.object({ ...fields, version: z.number().int().positive() }).strict();
const versionInput = z.object({ version: z.number().int().positive() }).strict();
const decideInput = z
  .object({
    decision: z.enum(["RECOMMEND", "NOT_RECOMMEND", "APPROVE", "RETURN", "REJECT"]),
    remarks: z.string().trim().max(1000).default(""),
    sanctioned: z.string().trim().regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount in rupees, e.g. 150000").optional(),
    version: z.number().int().positive(),
  })
  .strict();
const priced = (lines: z.infer<typeof line>[]) =>
  lines.map((l, i) => {
    const ratePaise = BigInt(l.rate) * 100n;
    return { position: i + 1, particulars: l.particulars, accountingUnit: l.accountingUnit, quantity: l.quantity, ratePaise, amountPaise: ratePaise * BigInt(l.quantity) };
  });
const snapshot = (d: { cfa: string; purpose: string; sanctioningHq: string; demandedPaise: bigint }, lines: ReturnType<typeof priced>) => ({
  cfa: d.cfa,
  purpose: d.purpose,
  sanctioningHq: d.sanctioningHq,
  demandedPaise: d.demandedPaise.toString(),
  lines: lines.map((l) => ({ ...l, ratePaise: l.ratePaise.toString(), amountPaise: l.amountPaise.toString() })),
});
const chainOf = (d: { level: string; unitId: string | null; groupId: string; directorateId: string }): Chain => ({ level: d.level as Chain["level"], institutionId: null, unitId: d.unitId, groupId: d.groupId, directorateId: d.directorateId });
// The chain starts above the raiser: a unit's CO starts at the Gp Cdr (an
// AO at the CO); a group demand skips the unit step, and a Gp Cdr's own
// starts at AD Adm.
function startIndex(actor: Actor, level: string, groupId: string) {
  if (level === "GROUP") return actor.assignments.some((a) => a.appointmentCode === "GP_CDR" && a.level === "GROUP" && a.anchor.groupId === groupId) ? 2 : 1;
  return actor.assignments.some((a) => a.appointmentCode === "CO" && a.level === "UNIT") ? 1 : 0;
}
// Releases whatever a demand still holds in the ledger.
async function releaseHeld(tx: Tx, d: { id: string; codeHeadId: string; year: string }, actorId: string, note: string) {
  const entries = await tx.ledgerEntry.findMany({ where: { demandId: d.id, kind: { in: ["COMMIT", "RELEASE"] } }, select: { kind: true, amountPaise: true } });
  const held = entries.reduce((n, e) => (e.kind === "COMMIT" ? n + e.amountPaise : n - e.amountPaise), 0n);
  if (held > 0n) await post(tx, { codeHeadId: d.codeHeadId, year: d.year, kind: "RELEASE", amountPaise: held, demandId: d.id, actorId, note });
}
export async function createDemand(actor: Actor, raw: unknown) {
  const input = createInput.parse(raw);
  const replay = await db.publicFundDemand.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (replay) {
    if (replay.createdById !== actor.id) throw new AppError(409, "This submission key was already used.");
    return { id: replay.id, status: replay.status, replayed: true };
  }
  const { level, id } = input.formation;
  const formation =
    level === "UNIT"
      ? actor.assignments.some((a) => unitPost(a, id)) && (await db.unit.findUnique({ where: { id }, include: { group: true } }).then((u) => u && { unitId: u.id, groupId: u.groupId, directorateId: u.group.directorateId }))
      : actor.assignments.some((a) => groupPost(a, id)) && (await db.group.findUnique({ where: { id } }).then((g) => g && { unitId: null, groupId: g.id, directorateId: g.directorateId }));
  if (!formation) throw new AppError(403, "Raise a demand from your own unit or group.");
  const lines = priced(input.lines);
  const total = lines.reduce((n, l) => n + l.amountPaise, 0n);
  const { year } = await resolveTrainingYear();
  return db.$transaction(async (tx) => {
    const head = await tx.codeHead.findUnique({ where: { id: input.codeHeadId } });
    if (!head || head.directorateId !== formation.directorateId || head.kind !== "PUBLIC") throw new AppError(400, "Choose a public fund code head of your directorate.");
    if (!head.active) throw new AppError(409, "This code head is closed.");
    if (!input.confirmDuplicate) {
      const twin = await tx.publicFundDemand.findFirst({
        where: { codeHeadId: head.id, year: year.label, status: { in: ["PENDING", "RETURNED"] }, demandedPaise: total, purpose: { equals: input.purpose, mode: "insensitive" }, ...(level === "UNIT" ? { unitId: formation.unitId } : { groupId: formation.groupId, level: "GROUP" }) },
      });
      if (twin) throw new AppError(409, "This looks like a duplicate of an open demand.");
    }
    let demand = await tx.publicFundDemand.create({
      data: { codeHeadId: head.id, year: year.label, level, ...formation, cfa: input.cfa, purpose: input.purpose, sanctioningHq: input.sanctioningHq, demandedPaise: total, createdById: actor.id, idempotencyKey: input.idempotencyKey, lines: { create: lines } },
    });
    await post(tx, { codeHeadId: head.id, year: year.label, kind: "COMMIT", amountPaise: total, demandId: demand.id, actorId: actor.id, note: "Demand submitted" });
    await tx.publicFundSubmission.create({ data: { demandId: demand.id, cycle: 1, snapshot: snapshot(demand, lines) } });
    const req = await openRequest(tx, { workflow: WORKFLOW, resourceId: demand.id, requesterId: actor.id, chain: chainOf(demand), startIndex: startIndex(actor, level, formation.groupId) });
    if (req.status !== demand.status) demand = await tx.publicFundDemand.update({ where: { id: demand.id }, data: { status: req.status } });
    await audit(tx, actor.id, "fund.demand.submitted", demand.id, { codeHeadId: head.id, demandedPaise: total.toString() });
    return { id: demand.id, status: demand.status, replayed: false };
  }, serializable);
}
async function forRaiser(tx: Tx, actor: Actor, id: string, version: number) {
  const d = await tx.publicFundDemand.findFirst({ where: { AND: [{ id }, fundScope(actor)] } });
  if (!d) throw new AppError(404, "Demand not found.");
  if (d.createdById !== actor.id) throw new AppError(403, "Only the officer who raised this demand can change it.");
  if (d.version !== version) throw new AppError(409, "This demand changed. Refresh and try again.");
  return d;
}
const bump = async (tx: Tx, d: { id: string; version: number }, data: Prisma.PublicFundDemandUpdateManyMutationInput) => {
  const updated = await tx.publicFundDemand.updateMany({ where: { id: d.id, version: d.version }, data: { ...data, version: { increment: 1 } } });
  if (!updated.count) throw new AppError(409, "This demand changed. Refresh and try again.");
};
export async function resubmitDemand(actor: Actor, id: string, raw: unknown) {
  const input = resubmitInput.parse(raw);
  const lines = priced(input.lines);
  const total = lines.reduce((n, l) => n + l.amountPaise, 0n);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (d.status !== "RETURNED") throw new AppError(409, "Only a returned demand can be edited.");
    await bump(tx, d, { cfa: input.cfa, purpose: input.purpose, sanctioningHq: input.sanctioningHq, demandedPaise: total });
    await tx.publicFundLine.deleteMany({ where: { demandId: id } });
    await tx.publicFundLine.createMany({ data: lines.map((l) => ({ ...l, demandId: id })) });
    await post(tx, { codeHeadId: d.codeHeadId, year: d.year, kind: "COMMIT", amountPaise: total, demandId: id, actorId: actor.id, note: "Demand sent again" });
    const req = await openRequest(tx, { workflow: WORKFLOW, resourceId: id, requesterId: actor.id, chain: chainOf(d) });
    await tx.publicFundDemand.update({ where: { id }, data: { status: req.status } });
    await tx.publicFundSubmission.create({ data: { demandId: id, cycle: req.cycle, snapshot: snapshot({ ...d, ...input, demandedPaise: total }, lines) } });
    await audit(tx, actor.id, "fund.demand.resubmitted", id, { cycle: req.cycle, demandedPaise: total.toString() });
    return { id, status: req.status, version: input.version + 1 };
  }, serializable);
}
export async function cancelDemand(actor: Actor, id: string, raw: unknown) {
  const input = versionInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (!["PENDING", "RETURNED"].includes(d.status)) throw new AppError(409, "This demand can no longer be cancelled.");
    await cancelRequest(tx, WORKFLOW, id, actor.id);
    await releaseHeld(tx, d, actor.id, "Demand cancelled");
    await bump(tx, d, { status: "CANCELLED" });
    await audit(tx, actor.id, "fund.demand.cancelled", id);
    return { id, status: "CANCELLED", version: input.version + 1 };
  }, serializable);
}
// The holder of the current step decides. A return or rejection frees the
// money held; the ADG's sanction (up to the demand) replaces it.
export async function decideDemand(actor: Actor, id: string, raw: unknown) {
  const input = decideInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await tx.publicFundDemand.findFirst({ where: { AND: [{ id }, fundScope(actor)] } });
    if (!d) throw new AppError(404, "Demand not found.");
    if (d.version !== input.version) throw new AppError(409, "This demand changed. Refresh and try again.");
    const sanctioned = input.sanctioned ? BigInt(input.sanctioned.split(".")[0]) * 100n + BigInt((input.sanctioned.split(".")[1] ?? "").padEnd(2, "0")) : d.demandedPaise;
    if (input.decision === "APPROVE" && (sanctioned <= 0n || sanctioned > d.demandedPaise)) throw new AppError(400, "Sanction an amount above zero and up to the amount demanded.");
    const req = await decide(tx, actor, { workflow: WORKFLOW, resourceId: id, decision: input.decision, remarks: input.remarks });
    if (req.status === "RETURNED" || req.status === "REJECTED") await releaseHeld(tx, d, actor.id, req.status === "RETURNED" ? "Demand returned" : "Demand rejected");
    if (req.status === "APPROVED") {
      await releaseHeld(tx, d, actor.id, "Sanctioned");
      await post(tx, { codeHeadId: d.codeHeadId, year: d.year, kind: "SANCTION", amountPaise: sanctioned, demandId: id, actorId: actor.id, note: input.remarks || "Sanctioned" });
    }
    await bump(tx, d, { status: req.status, ...(req.status === "APPROVED" ? { sanctionedPaise: sanctioned } : {}) });
    await audit(tx, actor.id, "fund.demand.decided", id, { decision: input.decision, stage: req.stageIndex, ...(req.status === "APPROVED" ? { sanctionedPaise: sanctioned.toString() } : {}) });
    return { id, status: req.status, version: input.version + 1 };
  }, serializable);
}
const include = { codeHead: { select: { code: true, name: true } }, lines: { orderBy: { position: "asc" } } } satisfies Prisma.PublicFundDemandInclude;
type Row = Prisma.PublicFundDemandGetPayload<{ include: typeof include }>;
async function present(actor: Actor, rows: Row[]) {
  const [requests, units, groups, people] = await Promise.all([
    db.approvalRequest.findMany({ where: { workflow: WORKFLOW, resourceId: { in: rows.map((r) => r.id) } } }),
    db.unit.findMany({ where: { id: { in: rows.flatMap((r) => (r.unitId ? [r.unitId] : [])) } }, select: { id: true, name: true } }),
    db.group.findMany({ where: { id: { in: rows.map((r) => r.groupId) } }, select: { id: true, name: true } }),
    db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } }),
  ]);
  const req = new Map(requests.map((r) => [r.resourceId, r]));
  const names = new Map([...units, ...groups, ...people].map((x) => [x.id, x.name]));
  return rows.map((r) => ({
    id: r.id,
    year: r.year,
    head: { id: r.codeHeadId, code: r.codeHead.code, name: r.codeHead.name },
    level: r.level,
    formation: names.get(r.unitId ?? r.groupId) ?? "",
    group: names.get(r.groupId) ?? "",
    cfa: r.cfa,
    purpose: r.purpose,
    sanctioningHq: r.sanctioningHq,
    demandedPaise: r.demandedPaise.toString(),
    sanctionedPaise: r.sanctionedPaise?.toString() ?? null,
    status: r.status,
    version: r.version,
    lines: r.lines.map((l) => ({ particulars: l.particulars, accountingUnit: l.accountingUnit, quantity: l.quantity, ratePaise: l.ratePaise.toString(), amountPaise: l.amountPaise.toString() })),
    raisedBy: names.get(r.createdById) ?? "",
    createdAt: r.createdAt,
    mine: r.createdById === actor.id,
    returnedToMe: r.status === "RETURNED" && r.createdById === actor.id,
    stageIndex: req.get(r.id)?.stageIndex ?? 0,
    startIndex: req.get(r.id)?.startIndex ?? 0,
    waitingSince: req.get(r.id)?.updatedAt ?? r.updatedAt,
  }));
}
export type DemandRow = Awaited<ReturnType<typeof present>>[number];
const awaitingMe = async (actor: Actor) => (await db.approvalRequest.findMany({ where: { AND: [await pendingWhere(actor), { workflow: WORKFLOW }] }, select: { resourceId: true } })).map((r) => r.resourceId);
export const DEMAND_QUEUES = ["pending", "process", "disposed"] as const;
export type DemandQueue = (typeof DEMAND_QUEUES)[number];
export async function listDemands(actor: Actor, f: { year?: string; q?: string; queue: DemandQueue }) {
  const { year } = await resolveTrainingYear(f.year);
  const search = terms(f.q ?? "").map((t) => ({ OR: [{ purpose: { contains: t, mode: "insensitive" as const } }, { codeHead: { code: { contains: t, mode: "insensitive" as const } } }, { codeHead: { name: { contains: t, mode: "insensitive" as const } } }] }));
  const base: Prisma.PublicFundDemandWhereInput[] = [fundScope(actor), { year: year.label }, ...search];
  const mine = await awaitingMe(actor);
  const queues: Record<DemandQueue, Prisma.PublicFundDemandWhereInput> = {
    pending: { id: { in: mine } },
    process: { status: { in: ["PENDING", "RETURNED"] } },
    disposed: { status: { in: ["APPROVED", "REJECTED", "CANCELLED"] } },
  };
  const count = (q: DemandQueue) => db.publicFundDemand.count({ where: { AND: [...base, queues[q]] } });
  const [rows, pending, process, disposed, sanctioned] = await Promise.all([
    db.publicFundDemand.findMany({ where: { AND: [...base, queues[f.queue]] }, include, orderBy: { createdAt: f.queue === "disposed" ? "desc" : "asc" }, take: 200 }),
    count("pending"),
    count("process"),
    count("disposed"),
    db.publicFundDemand.aggregate({ where: { AND: [...base, { status: "APPROVED" }] }, _sum: { sanctionedPaise: true } }),
  ]);
  return { year: year.label, rows: await present(actor, rows), counts: { pending, process, disposed }, sanctionedPaise: (sanctioned._sum.sanctionedPaise ?? 0n).toString() };
}
export async function getDemand(actor: Actor, id: string) {
  const d = await db.publicFundDemand.findFirst({ where: { AND: [{ id }, fundScope(actor)] }, include });
  if (!d) throw new AppError(404, "Demand not found.");
  const [row] = await present(actor, [d]);
  const [route, submissions, files, head, mine] = await Promise.all([
    timeline(WORKFLOW, id),
    db.publicFundSubmission.findMany({ where: { demandId: id }, orderBy: { cycle: "asc" } }),
    db.attachment.findMany({ where: { resourceType: "fund", resourceId: id, status: { not: "REJECTED" } }, select: { id: true, status: true, declaredType: true, size: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    balance(db, d.codeHeadId, d.year),
    awaitingMe(actor),
  ]);
  return {
    ...row,
    route,
    rounds: submissions.map((s) => ({ cycle: s.cycle, at: s.createdAt })),
    files,
    available: head.available.toString(),
    canDecide: mine.includes(id),
    canEdit: row.mine && d.status === "RETURNED",
    canCancel: row.mine && ["PENDING", "RETURNED"].includes(d.status),
    canUpload: row.mine && ["PENDING", "RETURNED"].includes(d.status),
  };
}
// Supporting documents through the scanned upload (storage "fund" branch).
export async function demandForFiles(actor: Actor, id: string, write: boolean) {
  const d = await db.publicFundDemand.findFirst({ where: { AND: [{ id }, fundScope(actor)] } });
  if (!d) throw new AppError(404, "Resource not found.");
  if (write && (d.createdById !== actor.id || !["PENDING", "RETURNED"].includes(d.status))) throw new AppError(403, "Only the officer who raised the demand adds documents, until it is decided.");
}
export async function fundInbox(actor: Actor) {
  const ids = await awaitingMe(actor);
  if (!ids.length) return [];
  const rows = await db.publicFundDemand.findMany({ where: { AND: [{ id: { in: ids } }, fundScope(actor)] }, include });
  return (await present(actor, rows)).sort((a, b) => +a.waitingSince - +b.waitingSince);
}
// What the demand form offers: the formations the actor raises from and
// the year's public code heads with their available balance.
export async function demandOptions(actor: Actor) {
  const { year } = await resolveTrainingYear();
  const units = actor.assignments.filter((a) => a.role === "CO" && a.level === "UNIT" && a.anchor.unitId).map((a) => a.anchor.unitId!);
  const groups = actor.assignments.filter((a) => GROUP_ROLES.includes(a.role) && a.level === "GROUP" && a.anchor.groupId).map((a) => a.anchor.groupId!);
  const [u, g] = await Promise.all([
    db.unit.findMany({ where: { id: { in: units } }, select: { id: true, name: true, group: { select: { directorateId: true } } } }),
    db.group.findMany({ where: { id: { in: groups } }, select: { id: true, name: true, directorateId: true } }),
  ]);
  const formations = [...u.map((x) => ({ level: "UNIT" as const, id: x.id, name: x.name, directorateId: x.group.directorateId })), ...g.map((x) => ({ level: "GROUP" as const, id: x.id, name: x.name, directorateId: x.directorateId }))];
  const dtes = [...new Set(formations.map((f) => f.directorateId))];
  const heads = await db.codeHead.findMany({ where: { directorateId: { in: dtes }, kind: "PUBLIC", active: true }, orderBy: { code: "asc" } });
  const balances = await Promise.all(heads.map((h) => balance(db, h.id, year.label)));
  return {
    year: year.label,
    formations: formations.map((f) => ({ level: f.level, id: f.id, name: f.name })),
    heads: heads.map((h, i) => ({ id: h.id, code: h.code, name: h.name, availablePaise: balances[i].available.toString() })),
    cfas: [...CFAS],
    canRaise: formations.length > 0,
  };
}
