
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { isFeedEnabled, readFeedScope, type FeedScope } from './venture-portal-feed-flag';
import { demoCompanyId } from '../../services/demoCompany';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see above
type ScmClient = SupabaseClient<any, any, any>;

/** Per-sweep cap. 25 matches amendment-command's drain and keeps the sweep well
 *  inside the Worker subrequest diet CLAUDE.md holds this repo to: one POST per
 *  document plus ONE rpc for the whole batch. */
export const VP_DRAIN_BATCH = 25;

/** Attempts before a row is parked as `failed` for a human to look at.
 *
 *  THE CONTRACT SAYS RETRY FOREVER. This does not, and the difference is
 *  deliberate: the contract's own table says a 422 "will not fix itself", so
 *  retrying one every five minutes until the heat death of the universe buys
 *  nothing and hides it. A parked row is visible on the admin page; an
 *  eternally-pending one is indistinguishable from a queue that is merely busy.
 *  Config refusals (401/503) do NOT consume an attempt — see classifyResponse. */
export const VP_MAX_ATTEMPTS = 6;

const VP_TIMEOUT_MS = 10_000;

/**
 * The states an outbox row may be in — the migration's CHECK constraint, in
 * TypeScript, once.
 *
 * ONE HOME, because it had three: this list, the status-counts loop in the route
 * and the `/rows` filter validation all spelled it by hand until
 * check-duplicated-decisions caught it. The SQL CHECK is unavoidably a fourth
 * spelling; nothing can import into a migration.
 *
 * The vocabulary is scm.autocount_outbox's ON PURPOSE so this system has one
 * dialect for "where is my outbox row" — but it is NOT the same list. That
 * outbox may grow a fifth state for a reason that has nothing to do with this
 * feed, and inheriting it would be the bug the duplicated-decision gate exists
 * to find.
 */
export const VP_ROW_STATUSES = ['pending', 'sent', 'failed', 'skipped'] as const;

/** The scm.sync_config keys this feed reads. One home, for VP_ROW_STATUSES'
 *  reason — the route listed them a second time to render them. */
export const VP_CONFIG_KEYS = ['vp.url', 'vp.secret', 'vp.since'] as const;

/**
 * The `op` a BACKFILL row carries, as written by `scm.vp_requeue_undelivered`
 * (migration `20260912T1800`). Every other value is a TRIGGER's `TG_OP` and
 * therefore a live save.
 *
 * SPELLED ONCE because the drain now sorts on it — live saves are delivered
 * ahead of a backfill, and getting this string wrong would silently invert that
 * (every row would look live, or every row would look backfilled, and the sweep
 * would still return 25 rows either way). The SQL is unavoidably a second
 * spelling; nothing can import into a migration.
 */
export const VP_RECONCILE_OP = 'RECONCILE';

export type VpConfig = { url: string; secret: string; since: string | null };

export type VpDrainSummary = {
  skipped?: string;
  processed: number;
  sent: number;
  failed: number;
  retried: number;
  outOfScope: number;
  changed: number;
};

type VpOutboxRow = {
  id: string;
  doc_no: string;
  op: string;
  attempts: number;
  revision: number;
};

type VpPayload = {
  docNo: string;
  deleted: boolean;
  snapshotAt: string;
  header?: Record<string, unknown> | null;
  items?: unknown[];
  payments?: unknown[];
  salesperson?: unknown;
};

const VP_PROD_HOSTS: readonly string[] = ['venture-portal-chi.vercel.app', 'erp.houzsventure.com'];

/** A staging copy carries prod's vp.url; staging must never write into the live portal (HC-SO-2611-088). */
export function vpUrlAllowed(url: string, environment: string | null): boolean {
  if (environment !== 'staging') return true;
  try {
    return !VP_PROD_HOSTS.includes(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * The receiver URL, the shared secret and the date floor.
 *
 * Returns null when the feed is not wired up yet, which is the normal state
 * before somebody fills the admin page in — never an error.
 */
export async function readVpConfig(
  sb: ScmClient,
  environment: string | null,
): Promise<VpConfig | null> {
  const { data, error } = await sb
    .from('sync_config')
    .select('k, v')
    .in('k', VP_CONFIG_KEYS as unknown as string[]);
  if (error) return null;
  const rows = (data as { k: string; v: string }[] | null) ?? [];
  const at = (k: string) => rows.find((r) => r.k === k)?.v.trim() || '';
  const url = at('vp.url');
  const secret = at('vp.secret');
  if (!url || !secret) return null;
  if (!vpUrlAllowed(url, environment)) return null;
  return { url, secret, since: at('vp.since') || null };
}

/**
 * What the portal's answer means for the row.
 *
 * `attempt` says whether this outcome is the DOCUMENT's fault. A missing secret
 * is ours, and must not burn the row's six attempts while somebody is still
 * filling in the config — otherwise enabling the feed a week late would find
 * every queued order already parked as failed.
 */
export function classifyVpResponse(status: number): {
  outcome: 'sent' | 'failed' | 'retry';
  attempt: boolean;
  note: string;
} {
  if (status >= 200 && status <= 299) {
    return { outcome: 'sent', attempt: true, note: '' };
  }
  if (status === 401) {
    return { outcome: 'retry', attempt: false, note: 'http 401 — wrong or missing shared secret; fix the secret on the feed settings page' };
  }
  if (status === 503) {
    return { outcome: 'retry', attempt: false, note: 'http 503 — the portal has no ERP_SYNC_SECRET set yet; nothing to fix on our side' };
  }
  if (status === 400 || status === 422) {
    return { outcome: 'failed', attempt: true, note: `http ${status} — the portal could not read this delivery; a person must look` };
  }
  return { outcome: 'retry', attempt: true, note: `http ${status}` };
}

function readPortalOutcome(body: string): string | null {
  try {
    const j = JSON.parse(body) as { outcome?: unknown; result?: unknown };
    const v = j.outcome ?? j.result;
    return typeof v === 'string' && v.length <= 40 ? v : null;
  } catch {
    return null;
  }
}

function inScope(scope: FeedScope, companyId: number | null): boolean {
  if (scope === 'off') return false;
  if (scope === 'all') return true;
  if (companyId == null) return false;
  return scope.includes(Number(companyId));
}

/**
 * Send every pending delivery, oldest first.
 *
 * `limit` is explicit rather than defaulted at the call sites that matter: the
 * cron uses the batch constant, the admin page's "send now" passes its own.
 */
export async function drainVenturePortalOutbox(
  env: Env,
  limit: number = VP_DRAIN_BATCH,
  fetchImpl: typeof fetch = fetch,
): Promise<VpDrainSummary> {
  const zero = { processed: 0, sent: 0, failed: 0, retried: 0, outOfScope: 0, changed: 0 };
  const sb = getSupabaseService(env);

  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', ...zero };

  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', ...zero };

  const { data: liveData, error: liveErr } = await sb
    .from('venture_portal_outbox')
    .select('id, doc_no, op, attempts, revision')
    .eq('status', 'pending')
    .lt('attempts', VP_MAX_ATTEMPTS)
    .neq('op', VP_RECONCILE_OP)
    .order('created_at', { ascending: true })
    .limit(limit);
  if (liveErr) return { skipped: 'query_failed', ...zero };

  const rows = (liveData as VpOutboxRow[] | null) ?? [];
  if (rows.length < limit) {
    const { data: backfillData, error: backfillErr } = await sb
      .from('venture_portal_outbox')
      .select('id, doc_no, op, attempts, revision')
      .eq('status', 'pending')
      .lt('attempts', VP_MAX_ATTEMPTS)
      .eq('op', VP_RECONCILE_OP)
      .order('created_at', { ascending: true })
      .limit(limit - rows.length);
    if (backfillErr) return { skipped: 'query_failed', ...zero };
    rows.push(...((backfillData as VpOutboxRow[] | null) ?? []));
  }
  if (!rows.length) return { ...zero };

  const docNos = rows.map((r) => r.doc_no);
  const { data: soData, error: soErr } = await sb
    .from('mfg_sales_orders')
    .select('doc_no, company_id, so_date')
    .in('doc_no', docNos);
  if (soErr) return { skipped: 'scope_read_failed', ...zero };
  const soByDoc = new Map<string, { company_id: number | null; so_date: string | null }>(
    ((soData ?? []) as { doc_no: string; company_id: number | null; so_date: string | null }[])
      .map((s) => [s.doc_no, { company_id: s.company_id, so_date: s.so_date }]),
  );

  /* A DEPARTED SALESPERSON'S OLD ORDER GOES ONCE MONEY REACHES IT AGAIN. The
     portal pays whoever collected the top-up of an order that was under its
     deposit when the portal started paying (owner 2026-11-07), so an order
     dated before vp.since whose salesperson has left and which took a payment
     dated on or after vp.since is delivered after all. scm.vp_old_orders_wanted
     says which, in one round trip, asked only about in-scope rows that are too
     old. Its error aborts the sweep like the scope read: answering "none" would
     mark the very rows it exists to send as skipped, and nothing re-queues a
     skipped row until the order is saved again or the reconcile finds it. */
  const isTooOld = (so: { so_date: string | null }) =>
    cfg.since != null && so.so_date != null && so.so_date < cfg.since;
  const oldInScope = [...new Set(rows.flatMap((r) => {
    const so = soByDoc.get(r.doc_no);
    return so && inScope(scope, so.company_id) && isTooOld(so) ? [r.doc_no] : [];
  }))];
  let wantedOld = new Set<string>();
  if (oldInScope.length) {
    const { data: wantedData, error: wantedErr } = await sb.rpc('vp_old_orders_wanted', {
      p_doc_nos: oldInScope,
      p_since: cfg.since,
    });
    if (wantedErr) return { skipped: 'scope_read_failed', ...zero };
    wantedOld = new Set((wantedData as string[] | null) ?? []);
  }

  const demoId = await demoCompanyId(env);
  if (demoId === 'unknown') return { skipped: 'scope_read_failed', ...zero };

  const summary = { ...zero };
  const deliverable: VpOutboxRow[] = [];
  for (const row of rows) {
    const so = soByDoc.get(row.doc_no);
    if (so) {
      const tooOld = isTooOld(so) && !wantedOld.has(row.doc_no);
      const demo = demoId !== null && Number(so.company_id) === demoId;
      if (demo || !inScope(scope, so.company_id) || tooOld) {
        await sb
          .from('venture_portal_outbox')
          .update({
            status: 'skipped',
            last_error: demo ? 'demo company' : tooOld ? `dated before vp.since (${cfg.since})` : 'company not enabled for the feed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);
        summary.outOfScope += 1;
        continue;
      }
    }
    deliverable.push(row);
  }
  if (!deliverable.length) return summary;

  const { data: built, error: buildErr } = await sb.rpc('vp_build_payloads', {
    p_doc_nos: deliverable.map((r) => r.doc_no),
  });
  if (buildErr || !built) {
    return { skipped: 'payload_build_failed', ...summary };
  }
  const payloadByDoc = new Map<string, VpPayload>(
    (built as VpPayload[]).map((p) => [p.docNo, p]),
  );

  for (const row of deliverable) {
    const payload = payloadByDoc.get(row.doc_no);
    if (!payload) {
      await markRetry(sb, row, 'the snapshot builder returned no payload for this document', true);
      summary.processed += 1;
      summary.retried += 1;
      continue;
    }

    const so = soByDoc.get(row.doc_no);
    if (so && !(await isFeedEnabled(sb, so.company_id))) break;

    summary.processed += 1;
    const result = await deliverOne(cfg, payload, fetchImpl);
    const verdict = classifyVpResponse(result.status);

    if (verdict.outcome === 'sent') {
      /* Sent only while nobody saved the order since this row was read. A save
         that landed after the payload was built bumped `revision` (the enqueue
         triggers' ON CONFLICT DO UPDATE); marking the row sent anyway would
         leave the portal a save behind with nothing queued — HC-SO-2609-271's
         header total, recomputed 1.6 s after its line, never reached it. Such a
         row stays pending and the next sweep sends the newer state.
         company-scope: the outbox has no company column; the row is addressed
         by its primary key, and `revision` is a version guard, not a key. */
      const { data: marked, error: markErr } = await sb
        .from('venture_portal_outbox')
        .update({
          status: 'sent',
          attempts: row.attempts + 1,
          last_error: null,
          portal_outcome: result.outcome,
          sent_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', row.id)
        .eq('revision', row.revision)
        .select('id')
        .maybeSingle();
      if (!markErr && !marked) {
        summary.changed += 1;
        continue;
      }
      summary.sent += 1;
      continue;
    }

    const note = result.transportError ? `${verdict.note} ${result.transportError}`.trim() : verdict.note;
    if (verdict.outcome === 'failed') {
      await markFailed(sb, row, note, verdict.attempt);
      summary.failed += 1;
      continue;
    }

    const attempts = verdict.attempt ? row.attempts + 1 : row.attempts;
    if (verdict.attempt && attempts >= VP_MAX_ATTEMPTS) {
      await markFailed(sb, row, `${note} (gave up after ${attempts} attempts)`, true);
      summary.failed += 1;
    } else {
      await markRetry(sb, row, note, verdict.attempt);
      summary.retried += 1;
    }
  }

  return summary;
}

async function markRetry(
  sb: ScmClient,
  row: VpOutboxRow,
  note: string,
  countAttempt: boolean,
): Promise<void> {
  await sb
    .from('venture_portal_outbox')
    .update({
      status: 'pending',
      attempts: countAttempt ? row.attempts + 1 : row.attempts,
      last_error: note,
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id);
}

async function markFailed(
  sb: ScmClient,
  row: VpOutboxRow,
  note: string,
  countAttempt: boolean,
): Promise<void> {
  await sb
    .from('venture_portal_outbox')
    .update({
      status: 'failed',
      attempts: countAttempt ? row.attempts + 1 : row.attempts,
      last_error: note,
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id);
}

async function deliverOne(
  cfg: VpConfig,
  payload: VpPayload,
  fetchImpl: typeof fetch,
): Promise<{ status: number; outcome: string | null; transportError: string | null }> {
  try {
    const res = await fetchImpl(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sync-secret': cfg.secret,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(VP_TIMEOUT_MS),
    });
    const body = await res.text().catch(() => '');
    return {
      status: res.status,
      outcome: res.ok ? readPortalOutcome(body) : null,
      transportError: res.ok ? null : body.slice(0, 300) || null,
    };
  } catch (e) {
    return { status: 0, outcome: null, transportError: String((e as Error | undefined)?.message ?? e).slice(0, 200) };
  }
}

/**
 * Probe the receiver's health endpoint with the configured secret.
 *
 * This is the "prove the route before any delivery" step the contract asks for,
 * turned into a button. It sends no sales-order data.
 */
export async function probeVenturePortal(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number; body: string; reason?: string }> {
  const sb = getSupabaseService(env);
  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { ok: false, status: 0, body: '', reason: 'not_configured' };
  const healthUrl = cfg.url.replace(/\/[^/]*$/, '/health');
  try {
    const res = await fetchImpl(healthUrl, {
      method: 'GET',
      headers: { 'x-sync-secret': cfg.secret },
      signal: AbortSignal.timeout(VP_TIMEOUT_MS),
    });
    const body = (await res.text().catch(() => '')).slice(0, 500);
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: '', reason: String((e as Error | undefined)?.message ?? e).slice(0, 200) };
  }
}

/**
 * Re-queue any in-scope sales order with no delivered row.
 *
 * THE BACKSTOP THAT MAKES "one order missed is impossible" more than a hope.
 * The capture trigger swallows its own errors on purpose — it must never roll
 * back a salesperson's Save — so a row CAN be missed, and this is what finds
 * it. Also picks up an order parked as `failed` once a person has cleared the
 * cause, an order that fell in scope later because somebody moved
 * vp.since back, and an old order the drain now sends
 * (scm.vp_old_orders_wanted) whose newest change or newest payment never
 * reached the portal — its rows from before 20261107T1212 say skipped.
 *
 * Returns the number of rows re-queued. Steady state is 0.
 */
export async function reconcileVenturePortalOutbox(
  env: Env,
  opts: { includeFailed: boolean },
): Promise<{ skipped?: string; requeued: number }> {
  const sb = getSupabaseService(env);
  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', requeued: 0 };
  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', requeued: 0 };

  const { data, error } = await sb.rpc('vp_requeue_undelivered', {
    p_companies: scope === 'all' ? null : scope,
    p_since: cfg.since,
    p_include_failed: opts.includeFailed,
  });
  if (error) return { skipped: 'requeue_failed', requeued: 0 };
  return { requeued: Number(data ?? 0) + await releaseParkedVpRows(sb, Date.now()) };
}

/** A parked delivery the portal never answered is tried again after this long. */
export const VP_PARKED_RETRY_MS = 60 * 60_000;

const VP_UNANSWERED = /^http (0|5\d\d)\b/;

/**
 * Put back in the queue the deliveries parked because the portal did not answer
 * (timeout or 5xx), unless a later row already carries the order. A refusal
 * (400 / 422), or one a person marked as dealt with, stays parked. Returns rows released.
 */
export async function releaseParkedVpRows(sb: ScmClient, nowMs: number): Promise<number> {
  const { data, error } = await sb
    .from('venture_portal_outbox')
    .select('id, doc_no, last_error, updated_at')
    .eq('status', 'failed')
    .is('closed_at', null)
    .lt('updated_at', new Date(nowMs - VP_PARKED_RETRY_MS).toISOString())
    .order('updated_at', { ascending: false })
    .limit(500);
  if (error) return 0;
  const parked = ((data as { id: string; doc_no: string; last_error: string | null; updated_at: string }[] | null) ?? [])
    .filter((r) => VP_UNANSWERED.test(r.last_error ?? ''));
  if (!parked.length) return 0;

  const docNos = [...new Set(parked.map((r) => r.doc_no))];
  const oldest = parked[parked.length - 1].updated_at;
  const [waiting, delivered] = await Promise.all([
    sb.from('venture_portal_outbox').select('doc_no').eq('status', 'pending').in('doc_no', docNos),
    sb.from('venture_portal_outbox').select('doc_no, sent_at').eq('status', 'sent').in('doc_no', docNos)
      .gt('sent_at', oldest).order('sent_at', { ascending: false }),
  ]);
  if (waiting.error || delivered.error) return 0;
  const queued = new Set(((waiting.data as { doc_no: string }[] | null) ?? []).map((r) => r.doc_no));
  const sent = (delivered.data as { doc_no: string; sent_at: string }[] | null) ?? [];

  let released = 0;
  for (const row of parked) {
    if (queued.has(row.doc_no)) continue;
    if (sent.some((s) => s.doc_no === row.doc_no && Date.parse(s.sent_at) > Date.parse(row.updated_at))) continue;
    queued.add(row.doc_no);
    const { error: updErr } = await sb
      .from('venture_portal_outbox')
      .update({ status: 'pending', op: VP_RECONCILE_OP, attempts: 0, updated_at: new Date(nowMs).toISOString(), queued_at: new Date(nowMs).toISOString() })
      .eq('id', row.id)
      .eq('status', 'failed');
    if (!updErr) released += 1;
  }
  return released;
}

// ---------------------------------------------------------------------------
// THE KEY THIS SIDE MINTS
//
// Owner 2026-09-13: 「那边 generate 一个 API key 出来；我这边只需要填那个 API
// key，它就可以 link 起来了」. Before this, linking the two systems meant
// inventing a string and typing the SAME string into two places — and a
// hand-invented shared secret is the one configuration mistake here that cannot
// be undone by fixing it later: a short one on a public receiver is guessable,
// and a delivery cannot be recalled.
//
// So the key is minted HERE, shown once, and pasted on the portal. The portal
// side (its PRs #117 + #118, live) reads a key pasted on its own page, so there
// is exactly one place a human types it, and it is not this one.
//
// IT LIVES IN THE SENDER MODULE because this module is already the one home for
// what `vp.secret` IS — VP_CONFIG_KEYS and readVpConfig are above. The route
// mints through here so "a Venture Portal key" has one definition, and its
// shape can be pinned by a test without booting a router.
// ---------------------------------------------------------------------------

/** 64 URL-SAFE SYMBOLS, and the count is load-bearing — see mintVpSecret. */
export const VP_SECRET_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** 48 characters = 288 bits. The portal's floor is 32 characters
 *  (ERP_SYNC_SECRET_MIN_LENGTH in its src/lib/erp-sync/auth.ts [external]), and
 *  this feed's own MIN_SECRET_LEN is the same 32, so a generated key clears both
 *  with room to spare. */
export const VP_SECRET_LENGTH = 48;

/**
 * A new shared secret.
 *
 * `byte & 63` is UNIFORM because 64 divides 256 exactly — every symbol is
 * reachable from exactly four byte values. That is why the alphabet is 64 long
 * and not 62: a `% 62` over an alphanumeric alphabet would make the first two
 * symbols likelier than the rest, and the usual fix (reject and re-draw) is code
 * nobody needs if the arithmetic is chosen not to need it. A test pins the
 * LENGTH of the alphabet for exactly this reason — shorten it and the bias is
 * silent.
 *
 * URL-safe rather than plain base64: this value is typed into a form on the
 * portal by a person and sent as an HTTP header, and `+`, `/` and `=` survive
 * neither road reliably.
 */
export function mintVpSecret(): string {
  const bytes = new Uint8Array(VP_SECRET_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += VP_SECRET_ALPHABET[b & 63];
  return out;
}

// ---------------------------------------------------------------------------
// SECONDS INSTEAD OF FIVE MINUTES — the kick
//
// Owner 2026-09-13: 「我要秒级 update 的」. The capture trigger already runs in
// the SAME TRANSACTION as the salesperson's Save, so nothing about WHEN we know
// changes here. What waited was the DRAIN, on the five-minute cron. This kicks
// the drain from the request that caused the change.
//
// WHAT IS DELIBERATELY UNCHANGED: both cron sweeps. They are the zero-loss
// guarantee and this is a latency optimisation sitting on top of them. A kick
// that is debounced away, lost with its isolate, or never scheduled at all
// (because the change came from a migration rather than a request) costs nothing
// but time — the sweep still collects it. Read every line below as best-effort,
// because that is what makes it safe to put on every write.
//
// WHY ~1.5 SECONDS AND NOT ZERO: the payload is built at SEND time (see the file
// header), so five edits to one order collapse into one delivery — but only if
// the delivery happens after the fifth. Saving a sales order and its lines is
// several requests in a row; draining instantly would POST the order once per
// request and the portal would upsert the same document four times over.
// ---------------------------------------------------------------------------

/** The debounce window AND the wait before the first sweep — ONE number on
 *  purpose. A write arriving inside the window is covered by the drain already
 *  scheduled, because that drain has not run yet and the arriving write's outbox
 *  row is already committed (the trigger is same-transaction, and this code runs
 *  after the response). Two numbers here would be two chances for a write to
 *  fall between them and wait for the cron. */
export const VP_KICK_DELAY_MS = 1_500;

/** Sweeps one kick may run: 4 x VP_DRAIN_BATCH = 100 documents, so a backfill or
 *  a POS rush clears in seconds rather than at 25 per five minutes. */
export const VP_KICK_MAX_SWEEPS = 4;


type VpKickSeams = { now: () => number; sleep: (ms: number) => Promise<void> };

const VP_KICK_PRODUCTION_SEAMS: VpKickSeams = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

let vpKickSeams: VpKickSeams = VP_KICK_PRODUCTION_SEAMS;
let vpLastKickAt = 0;

/**
 * Test seam — drop the debounce clock, and optionally replace the clock and the
 * 1.5 s wait so a test does not have to spend it.
 *
 * PRODUCTION CALLS THIS WITH NOTHING, and calling it with nothing restores the
 * real clock and the real sleep, so an override cannot leak into another test.
 * Same shape as primeWriteFreezeCache next door, and for the same reason:
 * vi.mock does not reliably intercept module imports under the Cloudflare
 * Workers pool, which is where this file's suite runs.
 */
export function resetVpKick(over?: Partial<VpKickSeams>): void {
  vpLastKickAt = 0;
  vpKickSeams = over ? { ...VP_KICK_PRODUCTION_SEAMS, ...over } : VP_KICK_PRODUCTION_SEAMS;
}

export type VpKickOutcome = 'scheduled' | 'debounced' | 'no_execution_context';

/**
 * Is another sweep worth running? PURE, so the decision can be pinned without a
 * database — the shape lib/write-freeze.ts's isFrozen is written in.
 *
 * THE TEST IS "DID A FULL BATCH LEAVE THE QUEUE", not "was a full batch
 * processed", and the difference is a real trap. A 401 leaves its row PENDING
 * and costs it no attempts (classifyVpResponse), so a queue of 25 rows against a
 * mismatched key would be `processed: 25` on every sweep — four sweeps, 100
 * POSTs, the same 25 rows, on every single kick, for as long as the two keys
 * disagree. Counting only the rows that actually LEFT `pending` stops after one
 * sweep in that case and still walks a real backfill down at 100 per kick.
 *
 * `outOfScope` counts, because those rows were cleared with no request at all —
 * continuing is nearly free and there may be hundreds more behind them.
 *
 * `changed` earns another sweep on its own: those orders were saved again while
 * their delivery was in flight, and the save that did it usually belongs to the
 * same Save press (a line, then the header total it recomputes), so its own kick
 * was debounced into this one. Without the sweep they would wait for the cron.
 *
 * Conservative where it is unsure, on purpose: 20 delivered and 5 retried stops
 * the kick, and the next save's kick or the five-minute sweep picks the rest up.
 * The cron is the guarantee; this is only the accelerator.
 */
export function vpKickSweepAgain(summary: VpDrainSummary): boolean {
  if (summary.skipped) return false;
  if (summary.changed > 0) return true;
  return summary.sent + summary.failed + summary.outOfScope >= VP_DRAIN_BATCH;
}

/**
 * Schedule a drain for the change this request just made.
 *
 * NEVER THROWS INTO THE REQUEST and never delays it: the wait and the sweeps all
 * happen inside ctx.waitUntil, after the response has been sent. A failure here
 * must be invisible to the person who pressed Save, because their save already
 * succeeded — the only consequence of losing a kick is that the order leaves on
 * the five-minute sweep instead of in a couple of seconds.
 *
 * `ctx` is `| null` rather than optional, per CLAUDE.md: it DECIDES whether
 * anything is scheduled at all, so every call site has to say which case it is
 * in. A Hono context with no ExecutionContext passes null and gets a truthful
 * answer back instead of a silent no-op.
 *
 * `afterDrain` runs in the SAME scheduled task once the sweeps are done — the
 * catalogue push (venture-portal-catalogue.ts), which the owner also asked to be
 * live (2026-09-24). One task, not two: the orders always go first, a debounced
 * write is covered by the task already scheduled, and a failed drain never
 * stops the step after it (nor the other way round). `| null` for the same
 * reason as `ctx`.
 */
export function kickVenturePortalDrain(
  env: Env,
  ctx: { waitUntil(p: Promise<unknown>): void } | null,
  afterDrain: ((env: Env) => Promise<unknown>) | null,
): VpKickOutcome {
  if (ctx == null) return 'no_execution_context';

  const now = vpKickSeams.now();
  if (now - vpLastKickAt < VP_KICK_DELAY_MS) return 'debounced';

  try {
    ctx.waitUntil(runVpKick(env, afterDrain));
    vpLastKickAt = now;
  } catch (e) {
    console.error('[vp-kick] could not schedule a drain', String((e as Error | undefined)?.message ?? e));
    return 'no_execution_context';
  }
  return 'scheduled';
}

async function runVpKick(env: Env, afterDrain: ((env: Env) => Promise<unknown>) | null): Promise<void> {
  try {
    await vpKickSeams.sleep(VP_KICK_DELAY_MS);
    for (let sweep = 0; sweep < VP_KICK_MAX_SWEEPS; sweep += 1) {
      const summary = await drainVenturePortalOutbox(env);
      if (!vpKickSweepAgain(summary)) break;
      if (summary.changed > 0) await vpKickSeams.sleep(VP_KICK_DELAY_MS);
    }
  } catch (e) {
    console.error('[vp-kick] drain failed', String((e as Error | undefined)?.message ?? e));
  }
  if (afterDrain == null) return;
  try {
    await afterDrain(env);
  } catch (e) {
    console.error('[vp-kick] the step after the drain failed', String((e as Error | undefined)?.message ?? e));
  }
}
