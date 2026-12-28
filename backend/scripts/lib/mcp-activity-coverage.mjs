export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/** The dataset is sampled, so a count is the sum of each point's sample weight. */
export function activitySql(days) {
  return `SELECT blob5 AS method, blob2 AS route,
  SUM(IF(blob3 < '300', _sample_interval, 0)) AS done,
  SUM(IF(blob3 >= '300', _sample_interval, 0)) AS refused,
  COUNT() AS points, MIN(timestamp) AS first_at, MAX(timestamp) AS last_at
FROM houzs_erp_metrics
WHERE timestamp > NOW() - INTERVAL '${days}' DAY AND blob1 = 'req' AND blob5 IN (${WRITE_METHODS.map((m) => `'${m}'`).join(', ')})
GROUP BY method, route ORDER BY done DESC LIMIT 5000 FORMAT JSON`;
}

const clean = (path) => path.replace(/\/+$/, '') || '/';
const shape = (path) => clean(path).replace(/:[A-Za-z0-9_]+(?:\{[^/]*\})?/g, ':x');

/** Where an activity row stands: the catalogue route it is, or null when the catalogue has no such route. */
export function matchActivity(row, routes) {
  const exact = routes.find((r) => r.method === row.method && clean(r.path) === clean(row.route));
  if (exact) return exact;
  const alike = routes.filter((r) => r.method === row.method && shape(r.path) === shape(row.route));
  return alike.length === 1 ? alike[0] : null;
}

/** open, or closed with the catalogue's reason, or missing. `gaps` are open routes the AI still cannot use, with why; `own` are closed routes a named tool does. */
export function statusOf(route, gaps, own) {
  if (!route) return { status: 'missing', reason: 'no such route in the ERP now: a refused path, or a page that has moved or retired' };
  const tool = own[`${route.method} ${route.path}`];
  if (tool) return { status: 'open', reason: `through ${tool}` };
  if (route.tier === 'never') return { status: 'closed', reason: route.reason ?? '' };
  const gap = gaps[`${route.method} ${route.path}`];
  if (gap) return { status: /and proposable/.test(gap) ? 'open' : 'blocked', reason: gap };
  return { status: 'open', reason: '' };
}

export function coverage(rows, routes, gaps, own) {
  return rows.map((row) => {
    const route = matchActivity(row, routes);
    return { method: row.method, route: route?.path ?? row.route, done: Math.round(Number(row.done)), refused: Math.round(Number(row.refused)), module: route?.module ?? '', tier: route?.tier ?? '', ...statusOf(route, gaps, own) };
  });
}

export function totals(list) {
  const out = {};
  for (const r of list) {
    const t = (out[r.status] ??= { actions: 0, done: 0 });
    t.actions += 1;
    t.done += r.done;
  }
  return out;
}
