import { AsyncLocalStorage } from "node:async_hooks";

const callerStore = new AsyncLocalStorage<string>();

/** Run fn with a caller label (an API route or a cron job) that every Supabase REST read under it is counted against; nests as outer>inner. */
export function withEgressCaller<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const outer = callerStore.getStore();
  return callerStore.run(outer ? `${outer}>${label}` : label, fn);
}

/** The caller label in effect now, "-" outside any request or job. */
export function egressCaller(): string {
  return callerStore.getStore() ?? "-";
}

/** An API path with its ids folded, so one route is one caller: /api/scm/so/SO-1234 -> /api/scm/so/:id. */
export function callerPath(method: string, pathname: string): string {
  return `${method} ${pathname.replace(/\/[^/]*\d[^/]*/g, "/:id")}`;
}

/** The table or rpc a PostgREST url reads: /rest/v1/mfg_sales_orders -> mfg_sales_orders, /rest/v1/rpc/f -> rpc/f. */
export function restTarget(url: string): string {
  const path = new URL(url).pathname;
  const i = path.indexOf("/rest/v1/");
  return i < 0 ? path : path.slice(i + "/rest/v1/".length);
}

/**
 * The response with its body counted: once supabase-js has read it, a
 * structured Workers Logs line `rest-bytes` with table, caller, method and
 * bytes, every day (YH 11 Dec 2026). Supabase's own logs carry
 * no response size (its egress guide says so), so this is the only per-table
 * record of PostgREST egress: sum `bytes` by `table` and `caller` in Workers
 * Observability.
 */
export function countRestBytes(res: Response, url: string, method: string): Response {
  if (!res.body) return res;
  const caller = egressCaller();
  let bytes = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      bytes += chunk.byteLength;
      ctl.enqueue(chunk);
    },
    flush() {
      console.log({ msg: "rest-bytes", table: restTarget(url), caller, method, bytes });
    },
  });
  return new Response(res.body.pipeThrough(counter), res);
}
