import { route } from "@/server/http";
import { createCodeHead, listCodeHeads } from "@/modules/funds/ledger";
// Code heads with the year's balances (?year=); keepers add new heads.
export const GET = route(({ actor, query }) => listCodeHeads(actor, query.get("year")?.slice(0, 20) || undefined));
export const POST = route(async ({ actor, body }) => createCodeHead(actor, await body()), 201);
