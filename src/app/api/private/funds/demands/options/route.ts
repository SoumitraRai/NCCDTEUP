import { route } from "@/server/http";
import { demandOptions } from "@/modules/funds/demands";
export const GET = route(({ actor }) => demandOptions(actor));
