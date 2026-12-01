import { route } from "@/server/http";
import { archiveCgf } from "@/modules/funds/cgf";
// Disposed demands, by directorate officers.
export const POST = route<{ id: string }>(async ({ actor, params, body }) => archiveCgf(actor, params.id, await body()));
