import { route } from "@/server/http";
import { cgfOptions } from "@/modules/funds/cgf";
export const GET = route(({ actor }) => cgfOptions(actor));
