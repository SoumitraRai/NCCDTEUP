import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/server/db";
import { AppError, type Actor } from "@/server/authorization";
import { audit } from "@/modules/audit";
import { cancelRequest, decide, openRequest, pendingWhere, stageOf, timeline, type Chain } from "@/modules/approvals/engine";
import { terms } from "@/modules/platform/query";
import { resolveTrainingYear } from "@/modules/platform/training-year";
import { balance, post } from "./ledger";
// CGF training-fund demands (docs/superpowers/specs/2026-11-26-cgf-design.md).
// A unit's CO/AO drafts a demand for one training event, attaches the
// Statement of Case and submits; the Gp Cdr recommends and the DDG sanctions.
type Tx = Prisma.TransactionClient;
const WORKFLOW = "CGF";
const serializable = { isolationLevel: "Serializable" as const };
const GROUP_ROLES = ["GROUP", "GROUP_STAFF"];
const DTE_ROLES = ["ADMIN", "DTE_STAFF"];
const OPEN = ["PENDING", "RETURNED"];
const DISPOSED = ["APPROVED", "REJECTED", "CANCELLED"];
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00Z`);
// Who sees a demand: its raiser, and officers whose post covers its unit,
// group or directorate. A draft is the raiser's alone.
export function cgfScope(actor: Actor): Prisma.CgfDemandWhereInput {
  const or: Prisma.CgfDemandWhereInput[] = [];
  for (const a of actor.assignments) {
    const { unitId, groupId, directorateId } = a.anchor;
    if (DTE_ROLES.includes(a.role) && directorateId) or.push({ directorateId });
    else if (GROUP_ROLES.includes(a.role) && groupId) or.push({ groupId });
    else if (a.role === "CO" && a.level === "UNIT" && unitId) or.push({ unitId });
  }
  return { OR: [{ createdById: actor.id }, { AND: [{ status: { not: "DRAFT" } }, { OR: or.length ? or : [{ id: { in: [] } }] }] }] };
}
const raisesFor = (actor: Actor, unitId: string) => actor.assignments.some((a) => a.role === "CO" && a.level === "UNIT" && a.anchor.unitId === unitId);
const archives = (actor: Actor, directorateId: string) => actor.assignments.some((a) => DTE_ROLES.includes(a.role) && a.anchor.directorateId === directorateId);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date.");
const line = z
  .object({
    category: z.string().trim().min(2, "Choose the expense head.").max(80, "Keep the expense head under 80 characters."),
    item: z.string().trim().min(2, "Describe each item.").max(200, "Keep each item under 200 characters."),
    quantity: z.coerce.number({ error: "Enter the quantity." }).int("Enter a whole quantity.").min(1, "Quantity must be at least 1.").max(100000, "Quantity must be at most 100000."),
    // Whole rupees for the line, as in the legacy form.
    amount: z.coerce.number({ error: "Enter the amount." }).int("Enter the amount in whole rupees.").min(1, "Amount must be at least ₹1.").max(100000000, "Amount is too large."),
    justification: z.string().trim().max(300, "Keep each justification under 300 characters.").default(""),
  })
  .strict();
const fields = {
  codeHeadId: z.string().min(1, "Choose the code head.").max(40),
  event: z.string().trim().min(3, "Enter the event.").max(150, "Keep the event under 150 characters."),
  cadets: z.coerce.number({ error: "Enter the number of cadets." }).int("Enter a whole number of cadets.").min(1, "Enter at least one cadet.").max(100000, "Cadets must be at most 100000."),
  start: date,
  end: date,
  purpose: z.string().trim().min(5, "Describe the purpose.").max(500, "Keep the purpose under 500 characters."),
  lines: z.array(line).min(1, "Add at least one item.").max(50, "At most 50 items."),
};
const createInput = z.object({ unitId: z.string().min(1, "Choose the unit.").max(40), ...fields, idempotencyKey: z.string().min(8).max(64) }).strict();
const editInput = z.object({ ...fields, version: z.number().int().positive() }).strict();
const submitInput = z.object({ version: z.number().int().positive(), confirmDuplicate: z.boolean().default(false) }).strict();
const resubmitInput = editInput.extend({ confirmDuplicate: z.boolean().default(false) }).strict();
const versionInput = z.object({ version: z.number().int().positive() }).strict();
const decideInput = z
  .object({
    decision: z.enum(["RECOMMEND", "NOT_RECOMMEND", "APPROVE", "RETURN", "REJECT"]),
    remarks: z.string().trim().max(1000).default(""),
    sanctioned: z.string().trim().regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount in rupees, e.g. 150000").optional(),
    version: z.number().int().positive(),
  })
  .strict();
type Fields = z.infer<z.ZodObject<typeof fields>>;
// Checks the dates and the head and prices the lines. The year is the
// training year the event starts in, and the event ends within it.
async function prepare(input: Fields, directorateId: string) {
  if (input.end < input.start) throw new AppError(400, "The event must end on or after its start.");
  const { years } = await resolveTrainingYear();
  const year = years.find((y) => ymd(y.startsOn) <= input.start && ymd(y.endsOn) >= input.start);
  if (!year) throw new AppError(400, "The start date is outside every training year.");
  if (input.end > ymd(year.endsOn)) throw new AppError(400, "The event must end within the training year it starts in.");
  const head = await db.codeHead.findUnique({ where: { id: input.codeHeadId } });
  if (!head || head.directorateId !== directorateId || head.kind !== "CGF") throw new AppError(400, "Choose a CGF code head of your directorate.");
  if (!head.active) throw new AppError(409, "This code head is closed.");
  const lines = input.lines.map((l, i) => ({ position: i + 1, category: l.category, item: l.item, quantity: l.quantity, amountPaise: BigInt(l.amount) * 100n, justification: l.justification }));
  const record = { codeHeadId: head.id, year: year.label, event: input.event, cadets: input.cadets, startDate: day(input.start), endDate: day(input.end), purpose: input.purpose, demandedPaise: lines.reduce((n, l) => n + l.amountPaise, 0n) };
  return { record, lines };
}
const chainOf = (d: { unitId: string; groupId: string; directorateId: string }): Chain => ({ level: "UNIT", institutionId: null, unitId: d.unitId, groupId: d.groupId, directorateId: d.directorateId });
async function releaseHeld(tx: Tx, d: { id: string; codeHeadId: string; year: string }, actorId: string, note: string) {
  const entries = await tx.ledgerEntry.findMany({ where: { demandId: d.id, kind: { in: ["COMMIT", "RELEASE"] } }, select: { kind: true, amountPaise: true } });
  const held = entries.reduce((n, e) => (e.kind === "COMMIT" ? n + e.amountPaise : n - e.amountPaise), 0n);
  if (held > 0n) await post(tx, { codeHeadId: d.codeHeadId, year: d.year, kind: "RELEASE", amountPaise: held, demandId: d.id, actorId, note });
}
async function forRaiser(tx: Tx, actor: Actor, id: string, version: number) {
  const d = await tx.cgfDemand.findFirst({ where: { AND: [{ id }, cgfScope(actor)] } });
  if (!d) throw new AppError(404, "Demand not found.");
  if (d.createdById !== actor.id) throw new AppError(403, "Only the officer who raised this demand can change it.");
  if (d.version !== version) throw new AppError(409, "This demand changed. Refresh and try again.");
  return d;
}
const bump = async (tx: Tx, d: { id: string; version: number }, data: Prisma.CgfDemandUpdateManyMutationInput) => {
  const updated = await tx.cgfDemand.updateMany({ where: { id: d.id, version: d.version }, data: { ...data, version: { increment: 1 } } });
  if (!updated.count) throw new AppError(409, "This demand changed. Refresh and try again.");
};
const replaceLines = async (tx: Tx, id: string, lines: Awaited<ReturnType<typeof prepare>>["lines"]) => {
  await tx.cgfLine.deleteMany({ where: { demandId: id } });
  await tx.cgfLine.createMany({ data: lines.map((l) => ({ ...l, demandId: id })) });
};
const socFiles = (tx: Tx, id: string) => tx.attachment.findMany({ where: { resourceType: "cgf", resourceId: id, purpose: "SOC", status: { not: "REJECTED" } }, select: { id: true } });
// Submitting (first or again) needs the Statement of Case, a look-alike
// check, and the total held on the head; each round is kept as a snapshot.
async function send(tx: Tx, actor: Actor, d: Prisma.CgfDemandGetPayload<object>, confirmDuplicate: boolean) {
  const soc = await socFiles(tx, d.id);
  if (!soc.length) throw new AppError(400, "Attach the Statement of Case before submitting.");
  if (!confirmDuplicate) {
    const twin = await tx.cgfDemand.findFirst({
      where: { id: { not: d.id }, unitId: d.unitId, status: { in: [...OPEN, "APPROVED"] }, event: { equals: d.event, mode: "insensitive" }, startDate: { lte: d.endDate }, endDate: { gte: d.startDate } },
    });
    if (twin) throw new AppError(409, "This looks like a duplicate of another demand for this event.");
  }
  await post(tx, { codeHeadId: d.codeHeadId, year: d.year, kind: "COMMIT", amountPaise: d.demandedPaise, demandId: d.id, actorId: actor.id, note: d.status === "DRAFT" ? "Demand submitted" : "Demand sent again" });
  const req = await openRequest(tx, { workflow: WORKFLOW, resourceId: d.id, requesterId: actor.id, chain: chainOf(d) });
  const lines = await tx.cgfLine.findMany({ where: { demandId: d.id }, orderBy: { position: "asc" } });
  await tx.cgfSubmission.create({
    data: {
      demandId: d.id,
      cycle: req.cycle,
      snapshot: {
        event: d.event,
        cadets: d.cadets,
        start: ymd(d.startDate),
        end: ymd(d.endDate),
        purpose: d.purpose,
        demandedPaise: d.demandedPaise.toString(),
        lines: lines.map((l) => ({ position: l.position, category: l.category, item: l.item, quantity: l.quantity, amountPaise: l.amountPaise.toString(), justification: l.justification })),
        statementOfCase: soc.map((f) => f.id),
      },
    },
  });
  return req;
}
export async function createCgfDraft(actor: Actor, raw: unknown) {
  const input = createInput.parse(raw);
  const replay = await db.cgfDemand.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (replay) {
    if (replay.createdById !== actor.id) throw new AppError(409, "This submission key was already used.");
    return { id: replay.id, status: replay.status, version: replay.version, replayed: true };
  }
  const unit = raisesFor(actor, input.unitId) && (await db.unit.findUnique({ where: { id: input.unitId }, include: { group: true } }));
  if (!unit) throw new AppError(403, "Raise a CGF demand from your own unit.");
  const { record, lines } = await prepare(input, unit.group.directorateId);
  return db.$transaction(async (tx) => {
    const d = await tx.cgfDemand.create({ data: { ...record, unitId: unit.id, groupId: unit.groupId, directorateId: unit.group.directorateId, createdById: actor.id, idempotencyKey: input.idempotencyKey, lines: { create: lines } } });
    await audit(tx, actor.id, "cgf.drafted", d.id, { codeHeadId: d.codeHeadId, demandedPaise: d.demandedPaise.toString() });
    return { id: d.id, status: d.status, version: d.version, replayed: false };
  }, serializable);
}
export async function editCgfDraft(actor: Actor, id: string, raw: unknown) {
  const input = editInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (d.status !== "DRAFT") throw new AppError(409, "Only a draft can be edited here.");
    const { record, lines } = await prepare(input, d.directorateId);
    await bump(tx, d, record);
    await replaceLines(tx, id, lines);
    await audit(tx, actor.id, "cgf.draft.edited", id, { demandedPaise: record.demandedPaise.toString() });
    return { id, status: d.status, version: input.version + 1 };
  }, serializable);
}
// A draft has never been submitted, so it goes for good. Its files are
// marked rejected, which removes their bytes on the worker's next pass.
export async function deleteCgfDraft(actor: Actor, id: string, raw: unknown) {
  const input = versionInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (d.status !== "DRAFT") throw new AppError(409, "Only a draft can be deleted.");
    await tx.attachment.updateMany({ where: { resourceType: "cgf", resourceId: id }, data: { status: "REJECTED", scannedAt: null } });
    await tx.cgfDemand.delete({ where: { id } });
    await audit(tx, actor.id, "cgf.draft.deleted", id, { event: d.event });
    return { id };
  }, serializable);
}
export async function submitCgf(actor: Actor, id: string, raw: unknown) {
  const input = submitInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (d.status !== "DRAFT") throw new AppError(409, "This demand has already been submitted.");
    const req = await send(tx, actor, d, input.confirmDuplicate);
    await bump(tx, d, { status: req.status });
    await audit(tx, actor.id, "cgf.submitted", id, { demandedPaise: d.demandedPaise.toString() });
    return { id, status: req.status, version: input.version + 1 };
  }, serializable);
}
export async function resubmitCgf(actor: Actor, id: string, raw: unknown) {
  const input = resubmitInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (d.status !== "RETURNED") throw new AppError(409, "Only a returned demand can be sent again.");
    const { record, lines } = await prepare(input, d.directorateId);
    await bump(tx, d, record);
    await replaceLines(tx, id, lines);
    const req = await send(tx, actor, { ...d, ...record, version: d.version + 1 }, input.confirmDuplicate);
    await tx.cgfDemand.update({ where: { id }, data: { status: req.status } });
    await audit(tx, actor.id, "cgf.resubmitted", id, { cycle: req.cycle, demandedPaise: record.demandedPaise.toString() });
    return { id, status: req.status, version: input.version + 1 };
  }, serializable);
}
export async function cancelCgf(actor: Actor, id: string, raw: unknown) {
  const input = versionInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await forRaiser(tx, actor, id, input.version);
    if (!OPEN.includes(d.status)) throw new AppError(409, "This demand can no longer be cancelled.");
    await cancelRequest(tx, WORKFLOW, id, actor.id);
    await releaseHeld(tx, d, actor.id, "Demand cancelled");
    await bump(tx, d, { status: "CANCELLED" });
    await audit(tx, actor.id, "cgf.cancelled", id);
    return { id, status: "CANCELLED", version: input.version + 1 };
  }, serializable);
}
// The holder of the current step decides. A return or rejection frees the
// money held; the DDG's sanction (up to the demand) replaces it.
export async function decideCgf(actor: Actor, id: string, raw: unknown) {
  const input = decideInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await tx.cgfDemand.findFirst({ where: { AND: [{ id }, cgfScope(actor)] } });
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
    await audit(tx, actor.id, "cgf.decided", id, { decision: input.decision, stage: req.stageIndex, ...(req.status === "APPROVED" ? { sanctionedPaise: sanctioned.toString() } : {}) });
    return { id, status: req.status, version: input.version + 1 };
  }, serializable);
}
// Directorate officers file away disposed demands; lists then hide them
// except in the Archived queue.
export async function archiveCgf(actor: Actor, id: string, raw: unknown) {
  const input = versionInput.parse(raw);
  return db.$transaction(async (tx) => {
    const d = await tx.cgfDemand.findFirst({ where: { AND: [{ id }, cgfScope(actor)] } });
    if (!d) throw new AppError(404, "Demand not found.");
    if (!archives(actor, d.directorateId)) throw new AppError(403, "Only directorate officers archive CGF demands.");
    if (d.version !== input.version) throw new AppError(409, "This demand changed. Refresh and try again.");
    if (!DISPOSED.includes(d.status) || d.archivedAt) throw new AppError(409, "Only a disposed demand can be archived.");
    await bump(tx, d, { archivedAt: new Date(), archivedById: actor.id });
    await audit(tx, actor.id, "cgf.archived", id);
    return { id, version: input.version + 1 };
  }, serializable);
}
const include = { codeHead: { select: { code: true, name: true } }, unit: { select: { name: true } }, lines: { orderBy: { position: "asc" } } } satisfies Prisma.CgfDemandInclude;
type Row = Prisma.CgfDemandGetPayload<{ include: typeof include }>;
async function present(actor: Actor, rows: Row[]) {
  const [requests, groups, people] = await Promise.all([
    db.approvalRequest.findMany({ where: { workflow: WORKFLOW, resourceId: { in: rows.map((r) => r.id) } } }),
    db.group.findMany({ where: { id: { in: rows.map((r) => r.groupId) } }, select: { id: true, name: true } }),
    db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true } }),
  ]);
  const req = new Map(requests.map((r) => [r.resourceId, r]));
  const names = new Map([...groups, ...people].map((x) => [x.id, x.name]));
  return rows.map((r) => ({
    id: r.id,
    year: r.year,
    head: { id: r.codeHeadId, code: r.codeHead.code, name: r.codeHead.name },
    unit: r.unit.name,
    group: names.get(r.groupId) ?? "",
    event: r.event,
    cadets: r.cadets,
    start: ymd(r.startDate),
    end: ymd(r.endDate),
    purpose: r.purpose,
    demandedPaise: r.demandedPaise.toString(),
    sanctionedPaise: r.sanctionedPaise?.toString() ?? null,
    status: r.status,
    archived: !!r.archivedAt,
    version: r.version,
    lines: r.lines.map((l) => ({ category: l.category, item: l.item, quantity: l.quantity, amountPaise: l.amountPaise.toString(), justification: l.justification })),
    raisedBy: names.get(r.createdById) ?? "",
    createdAt: r.createdAt,
    mine: r.createdById === actor.id,
    returnedToMe: r.status === "RETURNED" && r.createdById === actor.id,
    stageIndex: req.get(r.id)?.stageIndex ?? 0,
    startIndex: req.get(r.id)?.startIndex ?? 0,
    waitingSince: req.get(r.id)?.updatedAt ?? r.updatedAt,
  }));
}
export type CgfRow = Awaited<ReturnType<typeof present>>[number];
const awaitingMe = async (actor: Actor) => (await db.approvalRequest.findMany({ where: { AND: [await pendingWhere(actor), { workflow: WORKFLOW }] }, select: { resourceId: true, stageIndex: true } })).map((r) => ({ id: r.resourceId, stage: stageOf(WORKFLOW, r.stageIndex).code }));
export const CGF_QUEUES = ["pending", "drafts", "process", "disposed", "archived"] as const;
export type CgfQueue = (typeof CGF_QUEUES)[number];
export async function listCgf(actor: Actor, f: { year?: string; q?: string; queue: CgfQueue }) {
  const { year } = await resolveTrainingYear(f.year);
  const search = terms(f.q ?? "").map((t) => ({ OR: [{ event: { contains: t, mode: "insensitive" as const } }, { purpose: { contains: t, mode: "insensitive" as const } }, { unit: { name: { contains: t, mode: "insensitive" as const } } }] }));
  const base: Prisma.CgfDemandWhereInput[] = [cgfScope(actor), { year: year.label }, ...search];
  const mine = (await awaitingMe(actor)).map((r) => r.id);
  const queues: Record<CgfQueue, Prisma.CgfDemandWhereInput> = {
    pending: { id: { in: mine } },
    drafts: { status: "DRAFT", createdById: actor.id },
    process: { status: { in: OPEN } },
    disposed: { status: { in: DISPOSED }, archivedAt: null },
    archived: { archivedAt: { not: null } },
  };
  const count = (q: CgfQueue) => db.cgfDemand.count({ where: { AND: [...base, queues[q]] } });
  const [rows, pending, drafts, process, disposed, archived, demanded, sanctioned] = await Promise.all([
    db.cgfDemand.findMany({ where: { AND: [...base, queues[f.queue]] }, include, orderBy: { createdAt: ["disposed", "archived"].includes(f.queue) ? "desc" : "asc" }, take: 200 }),
    count("pending"),
    count("drafts"),
    count("process"),
    count("disposed"),
    count("archived"),
    db.cgfDemand.count({ where: { AND: [...base, { status: { not: "DRAFT" } }] } }),
    db.cgfDemand.aggregate({ where: { AND: [...base, { status: "APPROVED" }] }, _sum: { sanctionedPaise: true } }),
  ]);
  return {
    year: year.label,
    rows: await present(actor, rows),
    // Tiles: demanded (submitted at least once), processed (disposed,
    // archived or not), pending (in process) and archived.
    tiles: { demanded, processed: disposed + archived, pending: process, archived },
    counts: { pending, drafts, process, disposed, archived },
    sanctionedPaise: (sanctioned._sum.sanctionedPaise ?? 0n).toString(),
  };
}
// Which documents the actor may add now: the raiser the Statement of Case
// while drafting or returned, the Gp Cdr the Cdr R and the DDG the Noting
// while it waits at their step.
function uploads(actor: Actor, d: { id: string; createdById: string; status: string }, waiting: { id: string; stage: string }[]) {
  const at = waiting.find((w) => w.id === d.id)?.stage;
  return { soc: d.createdById === actor.id && ["DRAFT", "RETURNED"].includes(d.status), cdrR: at === "GP_CDR", noting: at === "DDG" };
}
export async function getCgf(actor: Actor, id: string) {
  const d = await db.cgfDemand.findFirst({ where: { AND: [{ id }, cgfScope(actor)] }, include });
  if (!d) throw new AppError(404, "Demand not found.");
  const [row] = await present(actor, [d]);
  const [route, submissions, files, head, waiting] = await Promise.all([
    timeline(WORKFLOW, id),
    db.cgfSubmission.findMany({ where: { demandId: id }, orderBy: { cycle: "asc" } }),
    db.attachment.findMany({ where: { resourceType: "cgf", resourceId: id, status: { not: "REJECTED" } }, select: { id: true, purpose: true, status: true, declaredType: true, size: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    balance(db, d.codeHeadId, d.year),
    awaitingMe(actor),
  ]);
  return {
    ...row,
    route,
    rounds: submissions.map((s) => ({ cycle: s.cycle, at: s.createdAt })),
    files,
    available: head.available.toString(),
    canDecide: waiting.some((w) => w.id === id),
    canEdit: row.mine && ["DRAFT", "RETURNED"].includes(d.status),
    canDelete: row.mine && d.status === "DRAFT",
    canSubmit: row.mine && d.status === "DRAFT",
    canCancel: row.mine && OPEN.includes(d.status),
    canArchive: DISPOSED.includes(d.status) && !d.archivedAt && archives(actor, d.directorateId),
    canUpload: uploads(actor, d, waiting),
  };
}
// Files through the scanned upload (storage "cgf" branch): reading follows
// the demand's scope, adding follows uploads() for the file's purpose.
export async function cgfForFiles(actor: Actor, id: string, write: boolean, purpose: string) {
  const d = await db.cgfDemand.findFirst({ where: { AND: [{ id }, cgfScope(actor)] } });
  if (!d) throw new AppError(404, "Resource not found.");
  if (!write) return;
  const may = uploads(actor, d, await awaitingMe(actor));
  const allowed = { SOC: may.soc, CDR_R: may.cdrR, NOTING: may.noting }[purpose];
  if (!allowed) throw new AppError(403, "This document cannot be added to the demand now.");
}
export async function cgfInbox(actor: Actor) {
  const ids = (await awaitingMe(actor)).map((r) => r.id);
  if (!ids.length) return [];
  const rows = await db.cgfDemand.findMany({ where: { AND: [{ id: { in: ids } }, cgfScope(actor)] }, include });
  return (await present(actor, rows)).sort((a, b) => +a.waitingSince - +b.waitingSince);
}
// What the demand form offers: the actor's units and the directorate's
// CGF heads with their available balance this year.
export async function cgfOptions(actor: Actor) {
  const { year } = await resolveTrainingYear();
  const unitIds = actor.assignments.filter((a) => a.role === "CO" && a.level === "UNIT" && a.anchor.unitId).map((a) => a.anchor.unitId!);
  const units = await db.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true, group: { select: { directorateId: true } } } });
  const heads = await db.codeHead.findMany({ where: { directorateId: { in: [...new Set(units.map((u) => u.group.directorateId))] }, kind: "CGF", active: true }, orderBy: { code: "asc" } });
  const balances = await Promise.all(heads.map((h) => balance(db, h.id, year.label)));
  return {
    year: year.label,
    units: units.map((u) => ({ id: u.id, name: u.name })),
    heads: heads.map((h, i) => ({ id: h.id, code: h.code, name: h.name, availablePaise: balances[i].available.toString() })),
    canRaise: units.length > 0,
  };
}
