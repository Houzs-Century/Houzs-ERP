// Read-only: does scm.lorry_latest_fixes(since) give the same lorries and fixes as the
// old 24 h read (every row since, newest per lorry kept)? SELECTs only; exits 0 on any answer.
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL not set"); process.exit(1); }
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });
const out = (m) => console.log(process.env.GITHUB_ACTIONS ? `::notice::${m}` : m);

try {
  const [{ max }] = await pg`SELECT max(recorded_at) AS max FROM scm.lorry_positions`;
  if (!max) { out("lorry_positions is empty here: nothing to compare"); process.exit(0); }
  const since = new Date(new Date(max).getTime() - 24 * 3600_000).toISOString();
  const old = await pg`SELECT lorry_id, lat, lng, speed_kmh, heading, ignition, street, recorded_at, received_at
                         FROM scm.lorry_positions WHERE recorded_at >= ${since} ORDER BY recorded_at DESC, id`;
  const keep = new Map();
  for (const r of old) if (!keep.has(r.lorry_id)) keep.set(r.lorry_id, r);
  const fn = await pg`SELECT * FROM scm.lorry_latest_fixes(${since}::timestamptz)`;
  const key = (r) => `${r.lorry_id}|${new Date(r.recorded_at).toISOString()}|${r.lat}|${r.lng}`;
  const a = [...keep.values()].map(key).sort(), b = fn.map(key).sort();
  const same = a.length === b.length && a.every((k, i) => k === b[i]);
  const bytes = (rows) => JSON.stringify(rows).length;
  out(`window ${since} .. ${new Date(max).toISOString()}: old read ${old.length} rows (${bytes(old)} B JSON), kept ${keep.size} lorries; function ${fn.length} rows (${bytes(fn)} B JSON); same answer: ${same}`);
  if (!same) console.log(JSON.stringify({ old: a, fn: b }, null, 1));
  const plan = await pg.unsafe(`EXPLAIN SELECT * FROM scm.lorry_latest_fixes('${since}'::timestamptz)`);
  console.log(plan.map((p) => p["QUERY PLAN"]).join("\n"));
} finally {
  await pg.end();
}
