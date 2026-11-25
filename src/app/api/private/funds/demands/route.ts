import { z } from "zod";
import { route } from "@/server/http";
import { DEMAND_QUEUES, createDemand, listDemands } from "@/modules/funds/demands";
const queue = z.enum(DEMAND_QUEUES).catch("pending");
// ?queue=pending|process|disposed&year=&q=
export const GET = route(({ actor, query }) =>
  listDemands(actor, { queue: queue.parse(query.get("queue")), year: query.get("year")?.slice(0, 20) || undefined, q: query.get("q")?.slice(0, 200) || undefined }),
);
export const POST = route(async ({ actor, body }) => createDemand(actor, await body()), 201);
