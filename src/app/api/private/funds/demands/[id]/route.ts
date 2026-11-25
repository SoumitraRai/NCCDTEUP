import { route } from "@/server/http";
import { getDemand, resubmitDemand } from "@/modules/funds/demands";
type P = { id: string };
export const GET = route<P>(({ actor, params }) => getDemand(actor, params.id));
// Edit and send again after a return (the raiser only).
export const PATCH = route<P>(async ({ actor, params, body }) => resubmitDemand(actor, params.id, await body()));
