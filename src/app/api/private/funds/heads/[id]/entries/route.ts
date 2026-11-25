import { route } from "@/server/http";
import { moveFunds } from "@/modules/funds/ledger";
// Allot money into the head or withdraw it (keepers only).
export const POST = route<{ id: string }>(async ({ actor, params, body }) => moveFunds(actor, params.id, await body()), 201);
