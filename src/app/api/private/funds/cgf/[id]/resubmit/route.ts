import { route } from "@/server/http";
import { resubmitCgf } from "@/modules/funds/cgf";
// Edit a returned demand and send it again (the raiser only).
export const POST = route<{ id: string }>(async ({ actor, params, body }) => resubmitCgf(actor, params.id, await body()));
