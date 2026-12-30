import type { Env } from "../../types";
import { aiAnswer } from "./ai";
import { hubAnswer } from "./hub";
import { accountBookAnswer, mailAnswer, portalAnswer } from "./services";
import { pgStore, type Store } from "./store";

/** The stand-ins answer the services the ERP would call outside, inside the Worker; only src/review/ imports them.
 *  `.invalid` never resolves, so a call that somehow escaped would still reach nobody. */
export const HUB_URL = "https://it-hub.review.invalid";
export const AC_URL = "https://autocount.review.invalid";
export const PORTAL_URL = "https://venture-portal.review.invalid";
/** Not a key to anything. */
export const STAND_IN_KEY = "review-stand-in";

/** The app's settings with every outside service pointed at its stand-in. */
export function standInEnv(env: Env): Env {
  return {
    ...env,
    RESEND_API_KEY: STAND_IN_KEY,
    ANTHROPIC_API_KEY: STAND_IN_KEY,
    IT_HUB_URL: HUB_URL,
    IT_HUB_API_KEY_HOUZS: `${STAND_IN_KEY}:HOUZS`,
    IT_HUB_API_KEY_2990: `${STAND_IN_KEY}:2990`,
    AC_SYNC_URL: AC_URL,
    AC_SYNC_KEY: STAND_IN_KEY,
  } as Env;
}

type Answer = (request: Request, url: URL, store: () => Store) => Promise<Response>;

const ANSWERS: ReadonlyMap<string, Answer> = new Map<string, Answer>([
  ["https://api.resend.com", mailAnswer],
  ["https://api.anthropic.com", aiAnswer],
  [HUB_URL, hubAnswer],
  [AC_URL, accountBookAnswer],
  [PORTAL_URL, portalAnswer],
]);

let store: Store | null = null;

/** Where the fake IT Hub keeps what reviewers type. */
export function useStandInStore(next: Store | null): void {
  store = next;
}

export function useStandInDatabase(connectionString: string): void {
  store = pgStore(connectionString);
}

const storeInUse = (): Store => {
  if (!store) throw new Error("[review] the stand-in store is not set up");
  return store;
};

/** `fetch` that answers a stood-in service itself and hands every other call to `send`. */
export function standingIn(send: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const answer = ANSWERS.get(url.origin);
    if (!answer) return send(input, init);
    return answer(new Request(input, init), url, storeInUse);
  }) as typeof fetch;
}
