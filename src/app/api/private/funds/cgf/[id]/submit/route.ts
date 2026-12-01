import { route } from "@/server/http";
import { submitCgf } from "@/modules/funds/cgf";
export const POST = route<{ id: string }>(async ({ actor, params, body }) => submitCgf(actor, params.id, await body()));
