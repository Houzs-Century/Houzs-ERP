import { Hono } from "hono";
import { sql } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { closeQueueFailures, readJobs, readOpenTransferItems, readQueueFailures, readQueues, type OpenTransferItem } from "../services/healthMeasures";
import { githubCheckRows, storedGithubReading } from "../services/githubChecks";
import { requirePermission } from "../middleware/auth";
import { HEALTH_HUB_JOB } from "../services/healthHub";
import { hubTarget } from "../services/itHub";
import { scrubError } from "../services/serviceHealth";
import { FAILURES_FROM } from "../services/jobHealth";

const app = new Hono<{ Bindings: Env }>();

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

app.get("/jobs", async (c) => {
  try {
    const data = await readJobs(getDb(c.env), c.env, Date.now());
    return c.json({ ok: true, data });
  } catch (e) {
    return c.json({ ok: false, error: errMsg(e), data: [] });
  }
});

app.get("/queues", async (c) => {
  let db: ReturnType<typeof getDb>;
  try {
    db = getDb(c.env);
  } catch (e) {
    const error = errMsg(e);
    return c.json({ ok: false, error, queues: [], items: { ok: false, error }, failed_slip_scans: { ok: false, error } });
  }
  const readAt = new Date().toISOString();
  const queues = await readQueues(db, c.env);

  let items: { ok: true; rows: OpenTransferItem[] } | { ok: false; error: string };
  try {
    items = { ok: true, rows: await readOpenTransferItems(db) };
  } catch (e) {
    items = { ok: false, error: errMsg(e) };
  }

  let failedSlipScans: { ok: true; count_7d: number } | { ok: false; error: string };
  try {
    const [r] = await db.execute<{ n: number }>(
      // company-scope: system-wide count for IT health, no row data returned.
      sql`SELECT count(*)::int AS n FROM scm.scan_jobs
           WHERE document_type = 'SO' AND status = 'error' AND created_at > now() - interval '7 days'`,
    );
    failedSlipScans = { ok: true, count_7d: r.n };
  } catch (e) {
    failedSlipScans = { ok: false, error: errMsg(e) };
  }

  return c.json({ ok: true, read_at: readAt, failures_from: FAILURES_FROM, queues, items, failed_slip_scans: failedSlipScans });
});

app.get("/queues/:name/failures", async (c) => {
  const offset = Number(c.req.query("offset") ?? "0");
  if (!Number.isSafeInteger(offset) || offset < 0) return c.json({ error: "Reload the page and try again." }, 400);
  try {
    const page = await readQueueFailures(getDb(c.env), c.req.param("name"), offset);
    if (page === null) return c.json({ error: "There is no list for this one." }, 404);
    return c.json({ ok: true, ...page });
  } catch (e) {
    console.error("[system-health] list failures", e);
    return c.json({ error: "Could not load the list. Please try again." }, 500);
  }
});

app.post("/queues/:name/close", requirePermission("*"), async (c) => {
  const through = Date.parse(c.req.query("through") ?? "");
  if (Number.isNaN(through) || through > Date.now() + 60_000) {
    return c.json({ error: "Reload the page and try again: the time the list was read is missing." }, 400);
  }
  try {
    const closed = await closeQueueFailures(getDb(c.env), c.req.param("name"), new Date(through).toISOString(), c.get("user").id);
    if (closed === null) return c.json({ error: "This list cannot be closed here." }, 404);
    return c.json({ ok: true, closed });
  } catch (e) {
    console.error("[system-health] close failures", e);
    return c.json({ error: "Could not save this. Nothing was changed. Please try again." }, 500);
  }
});

app.get("/github-checks", async (c) => {
  try {
    const reading = await storedGithubReading(c.env);
    return c.json({ ok: true, read_at: reading?.read_at ?? null, data: githubCheckRows(reading, !!c.env.GITHUB_TOKEN, Date.now()) });
  } catch (e) {
    return c.json({ ok: false, error: errMsg(e), read_at: null, data: [] });
  }
});

app.get("/hub-report", async (c) => {
  const configured = hubTarget(c.env) !== null;
  try {
    const [r] = await getDb(c.env).execute<{
      last_success_at: string | null;
      last_failure_at: string | null;
      last_error: string | null;
    }>(sql`
      SELECT max(started_at) FILTER (WHERE status = 'ok') AS last_success_at,
             max(started_at) FILTER (WHERE status = 'error') AS last_failure_at,
             (SELECT left(error, 300) FROM public.job_runs
               WHERE job = ${HEALTH_HUB_JOB} AND status = 'error'
               ORDER BY started_at DESC LIMIT 1) AS last_error
        FROM public.job_runs
       WHERE job = ${HEALTH_HUB_JOB}`);
    return c.json({
      ok: true,
      configured,
      last_success_at: iso(r.last_success_at),
      last_failure_at: iso(r.last_failure_at),
      last_error: scrubError(r.last_error),
    });
  } catch (e) {
    return c.json({ ok: false, configured, error: errMsg(e) });
  }
});

export default app;
