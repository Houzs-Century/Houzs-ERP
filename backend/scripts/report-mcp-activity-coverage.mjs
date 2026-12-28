/** Read-only: every write staff made in the last DAYS days (default 90), matched to the AI Connector's write
 *  catalogue as open, blocked (open but not usable yet), closed with its reason, or missing (owner 2026-12-25).
 *  Source 1 is the request meter (Analytics Engine, houzs_erp_metrics): route pattern, method and status of every call.
 *  Source 2 is the ERP's own audit tables, grouped by record type and action, hand-made rows only.
 *  Prints route patterns and counts; never a name, a document number or a value.
 *  Run: Actions -> "Run a backend script on production", report-mcp-activity-coverage.mjs, mode plan, env DAYS=90.
 *  Exits 0 for every real answer. */
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { activitySql, coverage, totals } from './lib/mcp-activity-coverage.mjs';
import { readAeAnswer } from './lib/slow-routes.mjs';

const DAYS = Number(process.env.DAYS || 90);
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 90) throw new Error('DAYS must be 1..90');
const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const { routes } = json('../src/services/mcp-write-catalog.json');
const { routes: gaps } = json('./mcp-write-gaps.json');
const { routes: deadEnds } = json('../src/services/mcp-dead-ends.json');
const { routes: own } = json('../src/services/mcp-own-tools.json');
let broke = false;

async function meter() {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` }, body: activitySql(DAYS),
  });
  const answer = readAeAnswer(res.status, await res.text());
  if (answer.kind !== 'ok') {
    console.log(`METER NOT READ (${answer.kind}): ${answer.message}`);
    broke = answer.kind === 'error';
    return;
  }
  const seen = answer.rows;
  console.log(`METER rows=${seen.length} from=${seen.map((r) => r.first_at).sort()[0]} to=${seen.map((r) => r.last_at).sort().at(-1)}`);
  const list = coverage(seen, routes, { ...gaps, ...deadEnds }, own);
  console.log(`TOTALS ${JSON.stringify(totals(list))}`);
  for (const r of list) console.log(['ROUTE', r.status, r.tier, r.module, r.done, r.refused, r.method, r.route, r.reason.slice(0, 140)].join('\t'));
}

async function audits() {
  const url = process.env.DATABASE_URL;
  if (!url) return console.log('AUDIT NOT READ: DATABASE_URL is not set');
  const pg = postgres(url, { ssl: 'require', prepare: false, max: 1 });
  const hand = '(system|auto-allocate|margin repair|import)';
  try {
    const groups = await pg.begin('read only', async (sql) => [
      ...(await sql`SELECT 'sales order' AS kind, action, count(*)::int AS n, count(DISTINCT actor_id)::int AS people FROM scm.mfg_so_audit_log
        WHERE created_at > now() - make_interval(days => ${DAYS}) AND coalesce(source, '') <> 'mcp' AND coalesce(actor_name_snapshot, '') !~* ${hand} GROUP BY 1, 2`),
      ...(await sql`SELECT entity_type AS kind, action, count(*)::int AS n, count(DISTINCT actor_id)::int AS people FROM scm.entity_audit_log
        WHERE created_at > now() - make_interval(days => ${DAYS}) AND coalesce(source, '') <> 'mcp' AND coalesce(actor_name_snapshot, '') !~* ${hand} GROUP BY 1, 2`),
      ...(await sql`SELECT 'service case' AS kind, action, count(*)::int AS n, count(DISTINCT user_id)::int AS people FROM public.assr_activity
        WHERE created_at::timestamptz > now() - make_interval(days => ${DAYS}) AND user_id IS NOT NULL GROUP BY 1, 2`),
      ...(await sql`SELECT 'project' AS kind, action, count(*)::int AS n, count(DISTINCT user_id)::int AS people FROM public.project_activity
        WHERE created_at::timestamptz > now() - make_interval(days => ${DAYS}) AND user_id IS NOT NULL GROUP BY 1, 2`),
      ...(await sql`SELECT coalesce(entity_type, '') AS kind, action, count(*)::int AS n, count(DISTINCT actor_id)::int AS people FROM public.audit_events
        WHERE created_at::timestamptz > now() - make_interval(days => ${DAYS}) AND actor_id IS NOT NULL GROUP BY 1, 2`),
      ...(await sql`SELECT 'AI CONNECTOR' AS kind, kind || ' ' || coalesce(outcome, 'open') AS action, count(*)::int AS n, count(DISTINCT user_id)::int AS people FROM public.mcp_pending_actions
        WHERE created_at > now() - make_interval(days => ${DAYS}) GROUP BY 1, 2`),
    ]);
    for (const g of groups.sort((a, b) => b.n - a.n)) console.log(['AUDIT', g.kind, g.action, g.n, g.people].join('\t'));
  } finally {
    await pg.end({ timeout: 5 });
  }
}

await meter();
await audits();
if (broke) process.exit(1);
