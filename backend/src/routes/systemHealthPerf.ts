import { Hono } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { scrubError } from "../services/serviceHealth";
import {
  SLOW_MS, egressLines, egressSql, readAeAnswer, routeLines, routeSql, totalsSql, writeRouteCompanySql, type AeRow,
} from "../../scripts/lib/slow-routes.mjs";

const MIN_COUNT = 20;
const TOP = 15;
const EVERY_ROUTE = 1000;
const MAX_HOSTS = 30;
const AE_TIMEOUT_MS = 10_000;
const REFUSED = "Cloudflare refused the token. AE_QUERY_TOKEN needs the permission Account Analytics: Read.";

type Account = { accountId: string; token: string };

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

const app = new Hono<{ Bindings: Env }>();

app.get("/perf", requirePermission("*"), async (c) => {
  const token = c.env.AE_QUERY_TOKEN?.trim();
  const accountId = c.env.CF_ACCOUNT_ID?.trim();
  if (!token || !accountId) {
    const needs = [!token && "AE_QUERY_TOKEN", !accountId && "CF_ACCOUNT_ID"].filter((n): n is string => !!n);
    return c.json({ configured: false as const, needs });
  }
  try {
    const [day, week, hosts] = await Promise.all([
      readWindow({ accountId, token }, 1),
      readWindow({ accountId, token }, 7),
      ask({ accountId, token }, egressSql(1, MAX_HOSTS)),
    ]);
    return c.json({
      configured: true as const,
      ok: true as const,
      slowMs: SLOW_MS,
      minCount: MIN_COUNT,
      windows: { "24h": day, "7d": week },
      egress: egressLines(hosts),
    });
  } catch (e) {
    console.error("[health/perf]", e);
    const error = scrubError(e instanceof Error ? e.message : String(e)) ?? "Analytics Engine did not answer";
    return c.json({ configured: true as const, ok: false as const, error });
  }
});

export default app;
