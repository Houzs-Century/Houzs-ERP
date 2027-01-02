import type { Env } from "../types";
import { SLOW_MS, egressLines, egressSql, readAeAnswer, routeLines, routeSql, totalsSql, writeRouteCompanySql, type AeRow, type HostLine, type RouteLine } from "../../scripts/lib/slow-routes.mjs";
import type { DetailSection } from "./healthDetails";

/** A call used less often than this is left out of "Slowest". */
export const MIN_COUNT = 20;
const TOP = 15;
const EVERY_ROUTE = 1000;
const MAX_HOSTS = 30;
const AE_TIMEOUT_MS = 10_000;
const REFUSED = "Cloudflare refused the token. AE_QUERY_TOKEN needs the permission Account Analytics: Read.";

type Account = { accountId: string; token: string };

export function analyticsAccount(env: Env): { account: Account } | { needs: string[] } {
  const token = env.AE_QUERY_TOKEN?.trim();
  const accountId = env.CF_ACCOUNT_ID?.trim();
  if (token && accountId) return { account: { accountId, token } };
  return { needs: [!token && "AE_QUERY_TOKEN", !accountId && "CF_ACCOUNT_ID"].filter((n): n is string => !!n) };
}

async function ask(account: Account, sql: string): Promise<AeRow[]> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account.accountId}/analytics_engine/sql`,
    { method: "POST", headers: { Authorization: `Bearer ${account.token}` }, body: sql, signal: AbortSignal.timeout(AE_TIMEOUT_MS) },
  );
  const answer = readAeAnswer(res.status, await res.text());
  if (answer.kind === "forbidden") throw new Error(REFUSED);
  if (answer.kind === "error") throw new Error(answer.message);
  return answer.rows;
}

async function readWindow(account: Account, days: number) {
  const [totals, routes, writes] = await Promise.all([
    ask(account, totalsSql(days)),
    ask(account, routeSql(days, EVERY_ROUTE)),
    ask(account, writeRouteCompanySql(days, TOP)),
  ]);
  const requests = routes.reduce((a, r) => a + r.n, 0);
  const slow = routes.reduce((a, r) => a + r.over_slow, 0);
  return {
    requests: Math.round(requests),
    slowRequests: Math.round(slow),
    slowSharePct: requests > 0 ? Math.round((10_000 * slow) / requests) / 100 : null,
    firstAt: totals[0]?.points ? String(totals[0].first_at) : null,
    lastAt: totals[0]?.points ? String(totals[0].last_at) : null,
    slowest: routeLines(routes.filter((r) => r.n >= MIN_COUNT).sort((a, b) => b.p95 - a.p95).slice(0, TOP)),
    busiest: routeLines([...routes].sort((a, b) => b.n - a.n).slice(0, TOP)),
    writesByCompany: routeLines(writes),
  };
}

export async function readServerCalls(account: Account) {
  const [day, week, hosts] = await Promise.all([readWindow(account, 1), readWindow(account, 7), ask(account, egressSql(1, MAX_HOSTS))]);
  return { slowMs: SLOW_MS, minCount: MIN_COUNT, windows: { "24h": day, "7d": week }, egress: egressLines(hosts) };
}

export type ServerCalls = Awaited<ReturnType<typeof readServerCalls>>;

const numberOf = (text: string): number | null => (Number.isFinite(Number(text)) ? Number(text) : null);

const callRow = (view: string, period: string, r: RouteLine) => ({
  view,
  period,
  name: `${r.method} ${r.route}`,
  company: r.company ? `Company no. ${r.company}` : "",
  count: r.n,
  usual_ms: numberOf(r.p50),
  slow_ms: numberOf(r.p95),
  very_slow_ms: numberOf(r.p99),
  worst_ms: numberOf(r.max),
  total_s: numberOf(r.total_s),
  slow_share: r["over3s%"] === "-" ? "" : `${r["over3s%"]}%`,
  database_ms: numberOf(r.db_ms),
  database_trips: r.db_n === "-" ? "" : r.db_n,
  failed: null,
});

const hostRow = (h: HostLine) => ({
  view: "Calls to other services", period: "24 hours", name: h.host, company: "", count: h.n, usual_ms: numberOf(h.avg), slow_ms: null, very_slow_ms: null,
  worst_ms: numberOf(h.max), total_s: null, slow_share: "", database_ms: null, database_trips: "", failed: h.failures,
});

const PERIODS = [["24h", "24 hours"], ["7d", "7 days"]] as const;

export function serverCallsSection(calls: ServerCalls, readAt: string): DetailSection {
  const rows = [
    ...PERIODS.flatMap(([key, period]) => [
      ...calls.windows[key].slowest.map((r) => callRow("Slowest", period, r)),
      ...calls.windows[key].busiest.map((r) => callRow("Busiest", period, r)),
      ...calls.windows[key].writesByCompany.map((r) => callRow("Saving, by company", period, r)),
    ]),
    ...calls.egress.map(hostRow),
  ];
  const say = ([key, period]: (typeof PERIODS)[number]) => {
    const w = calls.windows[key];
    return w.slowSharePct === null ? `no calls counted in ${period}` : `${w.slowSharePct}% of ${w.requests.toLocaleString("en-MY")} calls in ${period}`;
  };
  return {
    status: calls.windows["24h"].requests > 0 ? "ok" : "not_measured",
    summary: `Took over ${calls.slowMs / 1000} seconds: ${PERIODS.map(say).join(", ")}. Slowest lists calls used ${calls.minCount} times or more`,
    read_at: readAt,
    total: rows.length,
    rows,
  };
}
