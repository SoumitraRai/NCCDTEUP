import { route } from "@/server/http";
import { decideDemand } from "@/modules/funds/demands";
export const POST = route<{ id: string }>(async ({ actor, params, body }) => decideDemand(actor, params.id, await body()));
