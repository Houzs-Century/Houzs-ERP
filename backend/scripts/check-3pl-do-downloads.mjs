#!/usr/bin/env node
/* Read-only: has a real transporter signed in, or downloaded a Delivery Order, since SINCE (UTC, "YYYY-MM-DD HH:MM:SS")?
   Prints counts only. */
import postgres from 'postgres';
import { DATASET, readAeAnswer } from './lib/slow-routes.mjs';

const SINCE = process.env.SINCE ?? '';
if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(SINCE)) throw new Error('SINCE must be YYYY-MM-DD HH:MM:SS (UTC)');

const db = postgres(process.env.DATABASE_URL, { ssl: 'require', prepare: false, max: 1, fetch_types: false, connect_timeout: 15 });
try {
  const rows = await db.begin('READ ONLY', (tx) => tx.unsafe(
    `SELECT kind, count(*)::int AS n, count(*) FILTER (WHERE created_at >= $1::timestamp AT TIME ZONE 'UTC')::int AS since,
            max(created_at) AT TIME ZONE 'UTC' AS last_at
       FROM scm.threepl_events GROUP BY kind ORDER BY kind`, [SINCE]));
  console.log('sign-in events per kind (n = ever, since = after SINCE):');
  for (const r of rows) console.log(`  ${JSON.stringify(r)}`);
} finally {
  await db.end();
}

const res = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`,
  {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` },
    body: `SELECT blob5 AS method, blob2 AS route, blob3 AS status, sum(_sample_interval) AS n, count() AS points, max(timestamp) AS last_at
             FROM ${DATASET} WHERE blob1 = 'req' AND timestamp >= toDateTime('${SINCE}')
            GROUP BY method, route, status ORDER BY n DESC LIMIT 10000 FORMAT JSON`,
  },
);
const answer = readAeAnswer(res.status, await res.text());
if (answer.kind !== 'ok') throw new Error(`request metrics not read: ${answer.kind} ${answer.message}`);
console.log(`requests since: ${answer.rows.reduce((a, r) => a + r.n, 0)} in ${answer.rows.length} route/status groups`);
const portal = answer.rows.filter((r) => r.route.includes('threepl'));
console.log(`3PL portal groups: ${portal.length}`);
for (const r of portal) console.log(`  ${JSON.stringify(r)}`);
