import { route } from "@/server/http";
import { cancelDemand } from "@/modules/funds/demands";
export const POST = route<{ id: string }>(async ({ actor, params, body }) => cancelDemand(actor, params.id, await body()));
