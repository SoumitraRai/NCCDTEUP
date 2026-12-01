import { route } from "@/server/http";
import { deleteCgfDraft, editCgfDraft, getCgf } from "@/modules/funds/cgf";
type P = { id: string };
export const GET = route<P>(({ actor, params }) => getCgf(actor, params.id));
// Drafts only, by the raiser.
export const PATCH = route<P>(async ({ actor, params, body }) => editCgfDraft(actor, params.id, await body()));
export const DELETE = route<P>(async ({ actor, params, body }) => deleteCgfDraft(actor, params.id, await body()));
