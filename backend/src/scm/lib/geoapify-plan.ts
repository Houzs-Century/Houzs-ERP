import { z } from 'zod';
import type { QuotaItem } from './api-quota';

const CREDITS_CAP = 2500;
const PLANS_CAP = 5;
const TIMEOUT_MS = 20_000;
const ENDPOINT = 'https://api.geoapify.com/v1/routeplanner';
export const PLAN_LIMIT_REASON = 'daily free plan limit reached, plan by hand';

type LonLat = [number, number];
export type PlanStop = { ref: string; lat: number; lng: number; serviceMinutes: number };
export type PlanBody = {
  mode: 'drive';
  agents: Array<{ id: string; start_location: LonLat; end_location: LonLat }>;
  jobs: Array<{ id: string; location: LonLat; duration: number }>;
};
export type PlanRoute = { agentIndex: number; stopIds: string[] };
export type PlanCall = { ok: true; json: unknown } | { ok: false; reason: string };
export type PlanOutcome = { ok: true; routes: PlanRoute[]; unrouted: string[] } | { ok: false; reason: string };

/** Geoapify bills n * min(n, 10) credits for n unique locations (measured 14 Dec: 10 locations = 100). */
export const planCredits = (n: number): number => n * Math.min(n, 10);

export function buildPlanBody(input: { warehouse: { lat: number; lng: number }; lorryIds: string[]; stops: PlanStop[] }): PlanBody {
  const home: LonLat = [input.warehouse.lng, input.warehouse.lat];
  return {
    mode: 'drive',
    agents: input.lorryIds.map((id) => ({ id, start_location: home, end_location: home })),
    jobs: input.stops.map((s) => ({ id: s.ref, location: [s.lng, s.lat], duration: Math.round(s.serviceMinutes * 60) })),
  };
}

export function uniqueLocations(body: PlanBody): number {
  const all = [...body.agents.flatMap((a) => [a.start_location, a.end_location]), ...body.jobs.map((j) => j.location)];
  return new Set(all.map(([lng, lat]) => `${lng},${lat}`)).size;
}

const replySchema = z.object({
  features: z.array(z.object({
    properties: z.object({
      agent_index: z.number().int().min(0),
      actions: z.array(z.object({ job_id: z.string().optional() })),
    }),
  })),
});

/** Per agent, its stop ids in visiting order; start/end actions carry no job_id. Null if an agent_index is not one of the agents sent. */
export function parsePlan(json: unknown, agentCount: number): PlanRoute[] | null {
  const parsed = replySchema.safeParse(json);
  if (!parsed.success) return null;
  if (parsed.data.features.some((f) => f.properties.agent_index >= agentCount)) return null;
  return parsed.data.features
    .map((f) => ({
      agentIndex: f.properties.agent_index,
      stopIds: f.properties.actions.flatMap((a) => (a.job_id === undefined ? [] : [a.job_id])),
    }))
    .sort((a, b) => a.agentIndex - b.agentIndex);
}

export async function callGeoapifyPlan(apiKey: string, body: PlanBody): Promise<PlanCall> {
  try {
    const res = await fetch(`${ENDPOINT}?apiKey=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, reason: `Geoapify answered HTTP ${res.status}` };
    return { ok: true, json: await res.json() };
  } catch (error) {
    console.error('[geoapify-plan] request failed:', error instanceof Error ? error.name : 'unknown');
    return { ok: false, reason: 'Geoapify unreachable or unreadable reply' };
  }
}

export async function planWithQuota(input: {
  body: PlanBody;
  now: Date;
  reserve: (items: QuotaItem[]) => Promise<boolean>;
  call: (body: PlanBody) => Promise<PlanCall>;
}): Promise<PlanOutcome> {
  const day = input.now.toISOString().slice(0, 10);
  const allowed = await input.reserve([
    { counter: `geoapify_credits:day:${day}`, units: planCredits(uniqueLocations(input.body)), cap: CREDITS_CAP },
    { counter: `geoapify_plans:day:${day}`, units: 1, cap: PLANS_CAP },
  ]);
  if (!allowed) return { ok: false, reason: PLAN_LIMIT_REASON };
  const called = await input.call(input.body);
  if (!called.ok) return called;
  const routes = parsePlan(called.json, input.body.agents.length);
  if (!routes) return { ok: false, reason: 'Geoapify reply not understood' };
  const routed = new Set(routes.flatMap((r) => r.stopIds));
  return { ok: true, routes, unrouted: input.body.jobs.map((j) => j.id).filter((id) => !routed.has(id)) };
}
