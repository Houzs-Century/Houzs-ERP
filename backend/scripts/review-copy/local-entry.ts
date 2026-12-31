/* The app as `wrangler dev` serves it for a rehearsal: the ERP with the review
 * Worker's own stand-ins for the outside services. The Worker's outbound guard
 * is not loaded here, it allows only the hosted addresses; run-app.mjs gives
 * the app local addresses and no key. */
import erp from "../../src/index";
import { standInEnv, standingIn, useStandInDatabase } from "../../src/review/stand-ins";
import type { Env } from "../../src/types";

globalThis.fetch = standingIn(globalThis.fetch.bind(globalThis));

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    useStandInDatabase(env.HYPERDRIVE!.connectionString);
    return erp.fetch(request, standInEnv(env), ctx);
  },
};
