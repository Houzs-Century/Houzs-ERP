import { getPath } from "hono/utils/url";
import type { Env } from "../types";
import { egressPolicy, reviewEnv, settingsProblems, type ReviewBindings } from "./env";
import { setEgressPolicy } from "./install-guard";
import { readProof, type Proof, type ReviewAccount } from "./proof";
import { changesReviewAccount, isClosed } from "./refusals";
import { marked, unmarked } from "./session";
import { standInEnv, useStandInDatabase } from "./stand-ins";

type App = { fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> };

const RECHECK_MS = 60_000;

const refuse = (status: number, error: string) => Response.json({ error }, { status });
const UNAVAILABLE = "The review copy is not available right now.";

/** The ERP as the store-review copy serves it. Anything that cannot be proved is answered 503. */
export function reviewHandler(app: App, prove: (env: ReviewBindings) => Promise<Proof> = readProof) {
  let proved: { at: number; account: ReviewAccount } | null = null;
  return async (request: Request, env: ReviewBindings, ctx: ExecutionContext): Promise<Response> => {
    try {
      const path = getPath(request);
      if (isClosed(path)) return refuse(403, "This is not available in the review copy.");
      const settings = settingsProblems(env);
      if (settings.length) {
        setEgressPolicy(null);
        console.error("[review] refusing to serve:", settings.join("; "));
        return refuse(503, UNAVAILABLE);
      }
      setEgressPolicy(egressPolicy(env));
      if (!proved || Date.now() - proved.at > RECHECK_MS) {
        proved = null;
        const proof = await prove(env);
        if (!proof.account) {
          console.error("[review] refusing to serve:", proof.problems.join("; "));
          return refuse(503, UNAVAILABLE);
        }
        proved = { at: Date.now(), account: proof.account };
      }
      if (changesReviewAccount(request.method, path, proved.account)) {
        return refuse(403, "The review account and its password cannot be changed in the review copy.");
      }
      useStandInDatabase(env.HYPERDRIVE!.connectionString);
      const response = await app.fetch(unmarked(path, request), standInEnv(reviewEnv(env)), ctx);
      return await marked(path, request, response);
    } catch (err) {
      console.error("[review] request failed:", err instanceof Error ? err.message : String(err));
      return refuse(503, UNAVAILABLE);
    }
  };
}
