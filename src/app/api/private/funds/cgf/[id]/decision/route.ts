import { route } from "@/server/http";
import { decideCgf } from "@/modules/funds/cgf";
export const POST = route<{ id: string }>(async ({ actor, params, body }) => decideCgf(actor, params.id, await body()));
