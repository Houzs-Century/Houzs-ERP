import { AsyncLocalStorage } from "node:async_hooks";
import type { Env } from "../types";

type CallContext = { requestId: string; ownHost: string };

const context = new AsyncLocalStorage<CallContext>();
let metrics: Env["ERP_METRICS"];
let databaseHost = "";
let installed = false;

function hostOf(address: string | undefined): string {
  try {
    return address ? new URL(address).host : "";
  } catch {
    return "";
  }
}

function record(input: RequestInfo | URL, ms: number, outcome: string): void {
  try {
    const host = hostOf(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const call = context.getStore();
    if (!host || host === databaseHost || host === call?.ownHost) return;
    metrics?.writeDataPoint({ indexes: ["egress"], blobs: [host, outcome, call?.requestId ?? ""], doubles: [ms] });
  } catch {
  }
}

/** Runs one request so its outside calls carry its id and its own address is not counted. */
export function inOutsideCallContext<T>(call: CallContext, run: () => T): T {
  return context.run(call, run);
}

/**
 * Times each `fetch` to another host and writes one ERP_METRICS point under the
 * index 'egress': host, outcome ('2xx'..'5xx', 'timeout', 'error'), request id,
 * and milliseconds to the response headers. The host only, never the path: paths
 * and query strings here carry keys and device tokens. The Supabase host is the
 * database and is left out. The answer or error reaches the caller unchanged.
 * It wraps the global once per isolate, because @houzs-it/egress-tracking counts
 * database bytes only and sees none of these calls.
 */
export function watchOutsideCalls(env: Env): void {
  metrics = env.ERP_METRICS;
  databaseHost = hostOf(env.SUPABASE_URL);
  if (installed) return;
  installed = true;
  const send = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const started = Date.now();
    try {
      const res = await send.call(globalThis, input, init);
      record(input, Date.now() - started, `${Math.floor(res.status / 100)}xx`);
      return res;
    } catch (e) {
      const name = (e as { name?: string } | null)?.name;
      record(input, Date.now() - started, name === "TimeoutError" || name === "AbortError" ? "timeout" : "error");
      throw e;
    }
  }) as typeof fetch;
}
