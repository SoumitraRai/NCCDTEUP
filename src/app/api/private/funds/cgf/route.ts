import { z } from "zod";
import { route } from "@/server/http";
import { CGF_QUEUES, createCgfDraft, listCgf } from "@/modules/funds/cgf";
const queue = z.enum(CGF_QUEUES).catch("pending");
// ?queue=pending|drafts|process|disposed|archived&year=&q=
export const GET = route(({ actor, query }) =>
  listCgf(actor, { queue: queue.parse(query.get("queue")), year: query.get("year")?.slice(0, 20) || undefined, q: query.get("q")?.slice(0, 200) || undefined }),
);
// Creates a draft; it is submitted separately once the Statement of Case is attached.
export const POST = route(async ({ actor, body }) => createCgfDraft(actor, await body()), 201);
