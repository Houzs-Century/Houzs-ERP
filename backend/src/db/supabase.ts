import { createClient } from "@supabase/supabase-js";
import type { Env } from "../types";
import { recordStep } from "../lib/step-timing";
import { countRestBytes } from "@houzs-it/egress-tracking";
import { isMissingPacker, unsealRows } from "./packed";
import { warnWhenCapped } from "./row-cap";


function requireConfig(env: Env): { url: string; serviceKey: string } {
  const url = env.SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      "Supabase REST not configured — set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY " +
        "(SUPABASE_URL var + `wrangler secret put SUPABASE_SERVICE_ROLE_KEY`).",
    );
  }
  return { url, serviceKey };
}

const REST_RETRIES = 3;
async function retryingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  for (let i = 0; ; i++) {
    try {
      const t0 = Date.now();
      const res = await fetch(input, init);
      recordStep("db-rest", Date.now() - t0);
      if ((res.status === 502 || res.status === 503 || res.status === 504) && isRead && i < REST_RETRIES) {
        await new Promise((r) => setTimeout(r, 300 + i * 500));
        continue;
      }
      const url = input instanceof Request ? input.url : String(input);
      warnWhenCapped(url, res.headers.get("content-range"));
      return countRestBytes(res, url, method);
    } catch (e) {
      if (!isRead || i >= REST_RETRIES) throw e;
      await new Promise((r) => setTimeout(r, 300 + i * 500));
    }
  }
}

const PACKED = "application/vnd.houzs.packed";

async function packedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  const accept = headers.get("accept") ?? "*/*";
  const url = String(input);
  const isListRead = (init?.method ?? "GET").toUpperCase() === "GET"
    && (accept === "application/json" || accept === "*/*")
    && url.includes("/rest/v1/") && !url.includes("/rest/v1/rpc/");
  if (!isListRead) return retryingFetch(input, init);

  headers.set("accept", `${PACKED}, application/json;q=0.9`);
  const res = await retryingFetch(input, { ...init, headers });
  if (!res.ok) {
    const isJson = res.headers.get("content-type")?.includes("json");
    const error: unknown = isJson ? await res.clone().json() : null;
    if (!isMissingPacker(error)) return res;
    console.warn(`[packed] served plain: ${res.status} ${JSON.stringify(error).slice(0, 160)}`);
    return retryingFetch(input, init);
  }
  if (!res.headers.get("content-type")?.startsWith(PACKED)) return res;
  const sealed = new Uint8Array(await res.arrayBuffer());
  let json: Uint8Array;
  try {
    json = unsealRows(sealed);
  } catch (e) {
    console.warn(`[packed] served plain: ${String(e).slice(0, 160)}`);
    return retryingFetch(input, init);
  }
  const plain = new Headers(res.headers);
  plain.set("content-type", "application/json; charset=utf-8");
  plain.delete("content-length");
  plain.delete("content-encoding");
  return new Response(json, { status: res.status, statusText: res.statusText, headers: plain });
}

/**
 * Service-role client (full access, RLS bypassed) for the server-side SCM route
 * handlers. Built per request — a Worker request boundary can't share a client.
 */
/** Service-role client scoped to the `scm` schema (see below). With an actor, every
 *  call carries the Houzs user id as `x-houzs-user-id`, so database triggers can
 *  record who made a change (scm.fn_crew_actor reads it via PostgREST's
 *  request.headers); without one (scripts, crons) the change shows no user. The
 *  actor only labels the change, it decides nothing, so it defaults to none and
 *  the 94 existing callers and 74 test mocks stay as they are. */
export function getSupabaseService(env: Env, actorUserId: number | null = null) {
  const { url, serviceKey } = requireConfig(env);
  return createClient(url, serviceKey, {
    global: {
      fetch: env.REST_PACKED === "on" ? packedFetch : retryingFetch,
      headers: actorUserId != null && Number.isFinite(actorUserId) ? { "x-houzs-user-id": String(actorUserId) } : {},
    },
    db: { schema: "scm" },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** True when the Supabase REST keys are present (used to gate the SCM routes). */
export function isSupabaseConfigured(env: Env): boolean {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
}
