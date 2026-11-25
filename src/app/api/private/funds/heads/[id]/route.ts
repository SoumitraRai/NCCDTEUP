import { route } from "@/server/http";
import { headLedger } from "@/modules/funds/ledger";
export const GET = route<{ id: string }>(({ actor, params, query }) => headLedger(actor, params.id, query.get("year")?.slice(0, 20) || undefined));
