import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { getSupabaseService, isSupabaseConfigured } from "../db/supabase";
import type { Env } from "../types";
import type { DetailSection } from "./healthDetails";
import type { HealthCheck } from "./healthHub";
import { sessionSigningSecret } from "./session-pass";

const PROBE_LIMIT_MS = 5_000;

export type Probe = { bound: boolean; ok: boolean; latency_ms: number };
export type Inside = { storage: Probe; cache: Probe; supplyChain: Probe; signedSessions: boolean };

async function probe(bound: boolean, ask: () => Promise<boolean>): Promise<Probe> {
  if (!bound) return { bound, ok: false, latency_ms: 0 };
  let t0 = Date.now();
  for (let tries = 0; tries < 2; tries++) {
    t0 = Date.now();
    const limit = AbortSignal.timeout(PROBE_LIMIT_MS);
    const late = new Promise<false>((resolve) => limit.addEventListener("abort", () => resolve(false)));
    if (await Promise.race([ask().catch(() => false), late])) return { bound, ok: true, latency_ms: Date.now() - t0 };
  }
  return { bound, ok: false, latency_ms: Date.now() - t0 };
}

/** One small question to each, asked twice before it counts as down. */
export async function readInside(env: Env): Promise<Inside> {
  const [storage, cache, supplyChain] = await Promise.all([
    probe(!!env.SO_ITEM_PHOTOS, async () => { await env.SO_ITEM_PHOTOS.head("health:probe"); return true; }),
    probe(!!env.SESSION_CACHE, async () => { await env.SESSION_CACHE!.get("health:probe"); return true; }),
    probe(isSupabaseConfigured(env), async () => {
      const { error } = await getSupabaseService(env).from("suppliers").select("id").limit(1).abortSignal(AbortSignal.timeout(PROBE_LIMIT_MS));
      return !error;
    }),
  ]);
  return { storage, cache, supplyChain, signedSessions: sessionSigningSecret(env) !== null };
}

const SCREENS = "Orders, purchasing and stock screens cannot open";
const CACHE = "Screens still open, but slower";

export function insideCard({ cache, supplyChain }: Inside): HealthCheck {
  const base = { key: "connections", label: "Inside connections" };
  const down = [supplyChain.bound && !supplyChain.ok && `The supply-chain data does not answer. ${SCREENS}`, cache.bound && !cache.ok && `The quick memory (KV) does not answer. ${CACHE}`].filter((x): x is string => !!x);
  if (down.length) return { ...base, value: "Down", status: supplyChain.bound && !supplyChain.ok ? "critical" : "warning", summary: down[0]!, ...(down[1] ? { detail: down[1] } : {}) };
  const said = [supplyChain.bound && `Supply-chain data ${supplyChain.latency_ms} ms`, cache.bound && `quick memory ${cache.latency_ms} ms`].filter(Boolean).join(", ");
  return said ? { ...base, value: "OK", status: "ok", summary: said } : { ...base, value: "Not set up", status: "off", summary: "Not set up" };
}

export function insideRows(inside: Inside | null): DetailSection["rows"] {
  const row = (name: string, p: Probe | undefined, why: string, whenDown: string) => ({
    name, last_at: null,
    status: !p ? "not_measured" : !p.bound ? "off" : p.ok ? "ok" : whenDown,
    value: p?.ok ? `${p.latency_ms} ms` : "",
    note: !p ? "Could not be read" : !p.bound ? "Not set up" : p.ok ? "" : `Does not answer. ${why}`,
  });
  return [
    row("Supply-chain data", inside?.supplyChain, SCREENS, "critical"),
    row("Quick memory (KV)", inside?.cache, CACHE, "warning"),
    row("File storage", inside?.storage, "Photos and files cannot open", "critical"),
    {
      name: "Signed sessions", status: !inside ? "not_measured" : inside.signedSessions ? "ok" : "warning", value: inside ? (inside.signedSessions ? "On" : "Off") : "", last_at: null,
      note: !inside ? "Could not be read" : inside.signedSessions ? "A screen does not ask again who may see what" : "Each request asks again who may see what, so screens are slower",
    },
  ];
}

/** Light: a count over the small users table and the newest line of the change history by its index. */
export async function readPeopleCounts(db: DB): Promise<Record<string, number | string | null>> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
    const [r] = await tx.execute<{ active: number; invited: number; disabled: number; last_at: string | null }>(sql`
      -- company-scope: sign-in accounts of the whole system, three counts and one time
      SELECT count(*) FILTER (WHERE status = 'active')::int AS active, count(*) FILTER (WHERE status = 'invited')::int AS invited,
             count(*) FILTER (WHERE status = 'disabled')::int AS disabled,
             (SELECT created_at FROM public.audit_events ORDER BY created_at DESC LIMIT 1) AS last_at
        FROM public.users`);
    return { users_active: r!.active, users_invited: r!.invited, users_disabled: r!.disabled, ...(r!.last_at ? { last_event_at: new Date(r!.last_at).toISOString() } : {}) };
  });
}
