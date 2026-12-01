// Synthetic CGF code head, allotment and training-fund demands in each state,
// made through the real services so each carries a genuine ledger and
// approval history. Statements of Case are small generated images.
import { PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { db } from "../src/server/db";
import { actorById } from "../src/server/authorization";
import { istDate, resolveTrainingYear } from "../src/modules/platform/training-year";
import { storage, privateBucket } from "../src/server/storage";
import { createCodeHead, moveFunds } from "../src/modules/funds/ledger";
import { archiveCgf, createCgfDraft, decideCgf, submitCgf } from "../src/modules/funds/cgf";
const marker = "Synthetic seed CGF demand, not an NCC record.";
async function statementOfCase(demandId: string, ownerId: string) {
  const body = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#eef2ea" } })
    .composite([{ input: Buffer.from(`<svg width="640" height="480"><text x="40" y="240" font-size="28" font-family="sans-serif">Synthetic Statement of Case</text></svg>`) }])
    .png()
    .toBuffer();
  const objectKey = `seed/cgf-${demandId}.png`;
  await storage.send(new PutObjectCommand({ Bucket: privateBucket, Key: objectKey, Body: body, ContentType: "image/png" }));
  await db.attachment.create({ data: { ownerId, institutionId: "", resourceType: "cgf", resourceId: demandId, objectKey, declaredType: "image/png", size: body.length, status: "CLEAN", purpose: "SOC", scannedAt: new Date() } });
}
export async function seedCgf() {
  if (await db.cgfDemand.count({ where: { purpose: { startsWith: marker } } })) return;
  const as = actorById;
  const existing = await db.codeHead.findUnique({ where: { directorateId_code: { directorateId: "dte-up", code: "550/02" } } });
  const head = existing?.id ?? (await createCodeHead(await as("accts"), { code: "550/02", name: "CGF training fund", kind: "CGF" })).id;
  if (!existing) await moveFunds(await as("accts"), head, { kind: "ALLOT", amount: "600000", note: "Synthetic allotment, not an NCC figure" });
  // Upcoming dates, kept inside the current training year.
  const { year } = await resolveTrainingYear();
  const last = year.endsOn.toISOString().slice(0, 10);
  const inDays = (n: number) => {
    const d = new Date(Date.parse(`${istDate()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    return d > last ? last : d;
  };
  const version = async (id: string) => (await db.cgfDemand.findUniqueOrThrow({ where: { id } })).version;
  const decide = async (by: string, id: string, decision: string, extra: object = {}) => decideCgf(await as(by), id, { decision, remarks: "", version: await version(id), ...extra });
  const draft = async (by: string, unitId: string, event: string, cadets: number, from: number, days: number, lines: { category: string; item: string; quantity: number; amount: number; justification?: string }[]) =>
    createCgfDraft(await as(by), { unitId, codeHeadId: head, event, cadets, start: inDays(from), end: inDays(from + days), purpose: `${marker} ${event} for the unit's cadets.`, lines, idempotencyKey: crypto.randomUUID() });
  const sent = async (...args: Parameters<typeof draft>) => {
    const d = await draft(...args);
    await statementOfCase(d.id, args[0]);
    await submitCgf(await as(args[0]), d.id, { version: await version(d.id) });
    return d;
  };
  // A draft still waiting for its Statement of Case.
  await draft("ao", "unit-1", "Weapon training capsule", 80, 20, 2, [{ category: "Training aids", item: "Dummy rifles", quantity: 10, amount: 22000 }]);
  // Waiting at the Gp Cdr.
  await sent("ao", "unit-1", "Map reading capsule", 120, 10, 2, [{ category: "Training aids", item: "Map reading kits", quantity: 6, amount: 27000, justification: "One per section" }, { category: "Stationery", item: "Map sheets and markers", quantity: 1, amount: 4500 }]);
  // The CO's demand, recommended by the Gp Cdr, now with the DDG.
  const trek = await sent("co", "unit-1", "Trekking expedition", 40, 30, 5, [{ category: "Transport", item: "Bus hire", quantity: 2, amount: 36000 }, { category: "Messing", item: "Rations", quantity: 40, amount: 30000 }]);
  await decide("group", trek.id, "RECOMMEND");
  // Sanctioned for less than demanded.
  const firing = await sent("ao", "unit-1", "Firing practice", 150, 15, 1, [{ category: "Range charges", item: "Range hire", quantity: 1, amount: 18000 }, { category: "Transport", item: "Truck hire", quantity: 3, amount: 15000 }]);
  await decide("group", firing.id, "RECOMMEND");
  await decide("admin", firing.id, "APPROVE", { sanctioned: "28000" });
  // Raised by unit 2, returned by its Gp Cdr for a quotation.
  const firstAid = await sent("co2", "unit-2", "First-aid training", 60, 12, 1, [{ category: "Training aids", item: "First-aid manikin", quantity: 2, amount: 16000 }]);
  await decideCgf(await as("group2"), firstAid.id, { decision: "RETURN", remarks: "Attach the quotation.", version: await version(firstAid.id) });
  // Rejected by the DDG and archived by the Director.
  const band = await sent("ao", "unit-1", "Band practice", 30, 8, 3, [{ category: "Equipment", item: "Bugles", quantity: 4, amount: 24000 }]);
  await decide("group", band.id, "RECOMMEND");
  await decideCgf(await as("admin"), band.id, { decision: "REJECT", remarks: "Not a CGF item this year.", version: await version(band.id) });
  await archiveCgf(await as("dir"), band.id, { version: await version(band.id) });
}
