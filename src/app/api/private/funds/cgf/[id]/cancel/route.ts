import { route } from "@/server/http";
import { cancelCgf } from "@/modules/funds/cgf";
export const POST = route<{ id: string }>(async ({ actor, params, body }) => cancelCgf(actor, params.id, await body()));
