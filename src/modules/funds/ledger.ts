import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/server/db";
import { AppError, type Actor } from "@/server/authorization";
import { audit } from "@/modules/audit";
import { resolveTrainingYear } from "@/modules/platform/training-year";
// Code-head ledger (docs/superpowers/specs/2026-11-25-funds-design.md).
// A head's money is the sum of immutable entries; nothing is stored as a
// balance. The training year (April–March) is used as the financial year.
type Tx = Prisma.TransactionClient;
export const KINDS = ["ALLOT", "WITHDRAW", "COMMIT", "RELEASE", "SANCTION"] as const;
export type Kind = (typeof KINDS)[number];
export type Balance = { allotted: bigint; withdrawn: bigint; committed: bigint; sanctioned: bigint; available: bigint };
// Committed is what is still held: commitments less releases.
export function balanceOf(entries: { kind: string; amountPaise: bigint }[]): Balance {
  const sum = (k: Kind) => entries.filter((e) => e.kind === k).reduce((n, e) => n + e.amountPaise, 0n);
  const allotted = sum("ALLOT");
  const withdrawn = sum("WITHDRAW");
  const committed = sum("COMMIT") - sum("RELEASE");
  const sanctioned = sum("SANCTION");
  return { allotted, withdrawn, committed, sanctioned, available: allotted - withdrawn - committed - sanctioned };
}
export async function balance(tx: Tx | typeof db, codeHeadId: string, year: string) {
  return balanceOf(await tx.ledgerEntry.findMany({ where: { codeHeadId, year }, select: { kind: true, amountPaise: true } }));
}
const rupees = (p: bigint) => `₹${(p / 100n).toLocaleString("en-IN")}${p % 100n ? `.${(p % 100n).toString().padStart(2, "0")}` : ""}`;
// Appends one entry, refusing any that would take the available balance
// below zero. Callers run inside a serializable transaction. A sanction is
// posted just after its own commitment is released, so it always fits.
export async function post(tx: Tx, e: { codeHeadId: string; year: string; kind: Kind; amountPaise: bigint; demandId?: string; actorId: string; note?: string }) {
  if (e.amountPaise <= 0n) throw new AppError(400, "Amounts must be above zero.");
  if (["WITHDRAW", "COMMIT", "SANCTION"].includes(e.kind)) {
    const b = await balance(tx, e.codeHeadId, e.year);
    if (e.amountPaise > b.available) throw new AppError(409, `Only ${rupees(b.available)} is available in this code head.`);
  }
  return tx.ledgerEntry.create({ data: { codeHeadId: e.codeHeadId, year: e.year, kind: e.kind, amountPaise: e.amountPaise, demandId: e.demandId ?? null, actorId: e.actorId, note: e.note ?? "" } });
}
// Keepers of the code heads: directorate admins (DDG, ADG) and the
// Accounts Officer, in that directorate (provisional).
export const keeps = (actor: Actor, directorateId: string) =>
  actor.assignments.some((a) => a.level === "DIRECTORATE" && a.anchor.directorateId === directorateId && (a.role === "ADMIN" || a.appointmentCode === "ACCT_OFFR"));
const officerRoles = ["CO", "GROUP", "GROUP_STAFF", "ADMIN", "DTE_STAFF"];
// Code heads are visible to officers of the directorate (balances included).
const directorates = (actor: Actor) => [...new Set(actor.assignments.filter((a) => officerRoles.includes(a.role) && a.anchor.directorateId).map((a) => a.anchor.directorateId!))];
export async function listCodeHeads(actor: Actor, yearLabel?: string) {
  const { year } = await resolveTrainingYear(yearLabel);
  const dtes = directorates(actor);
  const heads = await db.codeHead.findMany({ where: { directorateId: { in: dtes } }, include: { entries: { where: { year: year.label }, select: { kind: true, amountPaise: true } } }, orderBy: { code: "asc" } });
  return {
    year: year.label,
    canKeep: dtes.some((d) => keeps(actor, d)),
    heads: heads.map((h) => {
      const b = balanceOf(h.entries);
      return { id: h.id, code: h.code, name: h.name, kind: h.kind, active: h.active, canKeep: keeps(actor, h.directorateId), ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.toString()])) as Record<keyof Balance, string> };
    }),
  };
}
// One head's entries for the year, newest first, with who made them.
export async function headLedger(actor: Actor, id: string, yearLabel?: string) {
  const { year } = await resolveTrainingYear(yearLabel);
  const head = await db.codeHead.findFirst({ where: { id, directorateId: { in: directorates(actor) } } });
  if (!head) throw new AppError(404, "Code head not found.");
  const entries = await db.ledgerEntry.findMany({ where: { codeHeadId: id, year: year.label }, orderBy: { createdAt: "desc" }, take: 500 });
  const demandIds = entries.flatMap((e) => (e.demandId ? [e.demandId] : []));
  // A public fund demand is named by its purpose, a CGF demand by its event.
  const [people, demands, cgf] = await Promise.all([
    db.user.findMany({ where: { id: { in: [...new Set(entries.map((e) => e.actorId))] } }, select: { id: true, name: true } }),
    db.publicFundDemand.findMany({ where: { id: { in: demandIds } }, select: { id: true, purpose: true } }),
    db.cgfDemand.findMany({ where: { id: { in: demandIds } }, select: { id: true, event: true } }),
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const purposes = new Map([...demands.map((d) => [d.id, d.purpose] as const), ...cgf.map((d) => [d.id, d.event] as const)]);
  const b = balanceOf(entries);
  return {
    year: year.label,
    head: { id: head.id, code: head.code, name: head.name, canKeep: keeps(actor, head.directorateId) },
    balance: Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.toString()])) as Record<keyof Balance, string>,
    entries: entries.map((e) => ({ id: e.id, kind: e.kind as Kind, amountPaise: e.amountPaise.toString(), by: names.get(e.actorId) ?? "", at: e.createdAt, note: e.note, demandId: e.demandId, demand: e.demandId ? (purposes.get(e.demandId) ?? "") : "" })),
  };
}
const rupeeAmount = z
  .string()
  .trim()
  .regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount in rupees, e.g. 150000")
  .transform((v) => BigInt(v.split(".")[0]) * 100n + BigInt((v.split(".")[1] ?? "").padEnd(2, "0")))
  .refine((p) => p > 0n, "Amounts must be above zero.");
// PUBLIC heads fund public fund demands, CGF heads training-fund demands.
const headInput = z.object({ code: z.string().trim().min(1, "Enter the code.").max(30, "Keep the code under 30 characters."), name: z.string().trim().min(3, "Enter the head's name.").max(120, "Keep the name under 120 characters."), kind: z.enum(["PUBLIC", "CGF"]).default("PUBLIC") }).strict();
const moveInput = z.object({ kind: z.enum(["ALLOT", "WITHDRAW"]), amount: rupeeAmount, note: z.string().trim().min(3, "Say where the money comes from or goes.").max(300, "Keep the note under 300 characters."), year: z.string().max(20).optional() }).strict();
const keeperDirectorate = (actor: Actor) => {
  const d = directorates(actor).find((x) => keeps(actor, x));
  if (!d) throw new AppError(403, "Only directorate admins and the Accounts Officer keep code heads.");
  return d;
};
export async function createCodeHead(actor: Actor, raw: unknown) {
  const input = headInput.parse(raw);
  const directorateId = keeperDirectorate(actor);
  return db.$transaction(async (tx) => {
    if (await tx.codeHead.findUnique({ where: { directorateId_code: { directorateId, code: input.code } } })) throw new AppError(409, "A code head with this code already exists.");
    const head = await tx.codeHead.create({ data: { ...input, directorateId } });
    await audit(tx, actor.id, "fund.head.created", head.id, input);
    return { id: head.id };
  });
}
// Allot money into a head for the year, or withdraw unspent money from it.
export async function moveFunds(actor: Actor, id: string, raw: unknown) {
  const input = moveInput.parse(raw);
  const { year } = await resolveTrainingYear(input.year);
  return db.$transaction(
    async (tx) => {
      const head = await tx.codeHead.findUnique({ where: { id } });
      if (!head || !keeps(actor, head.directorateId)) throw new AppError(403, "Only directorate admins and the Accounts Officer keep code heads.");
      if (!head.active) throw new AppError(409, "This code head is closed.");
      const entry = await post(tx, { codeHeadId: id, year: year.label, kind: input.kind, amountPaise: input.amount, actorId: actor.id, note: input.note });
      await audit(tx, actor.id, `fund.${input.kind.toLowerCase()}`, id, { year: year.label, amountPaise: input.amount.toString(), note: input.note });
      return { id: entry.id, balance: Object.fromEntries(Object.entries(await balance(tx, id, year.label)).map(([k, v]) => [k, v.toString()])) };
    },
    { isolationLevel: "Serializable" },
  );
}
