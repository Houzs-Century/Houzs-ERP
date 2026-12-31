import { guardedFetch, type EgressPolicy } from "./fetch-guard";
import { standingIn } from "./stand-ins";

let policy: EgressPolicy | null = null;

/** Until the handler has checked its settings the policy is null and every outside call is refused.
 *  Loading this module also turns the edge cache off: it is shared by address with the live Worker. */
export function setEgressPolicy(next: EgressPolicy | null): void {
  policy = next;
}

globalThis.fetch = standingIn(guardedFetch(globalThis.fetch.bind(globalThis), () => policy));

const noCache = { match: async () => undefined, put: async () => {}, delete: async () => false };
Object.defineProperty(globalThis, "caches", {
  value: { default: noCache, open: async () => noCache },
  configurable: true,
  writable: true,
});
