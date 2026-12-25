// ----------------------------------------------------------------------------
// mfg-so-fairs — the SO fair picker's endpoints.
//
// Mounted at /mfg-sales-orders BEFORE the main router so `/fair-options` is not
// swallowed by its `/:docNo`. It lives in its own file rather than in
// mfg-sales-orders.ts because that file is already OVER its recorded file-size
// ceiling, so anything that grows it is charged by the ratchet. Moving
// `/active-venue` here is what paid for the new endpoints.
//
// WHAT THIS IS FOR (owner, 2026-09-13). Until now a sales order recorded its
// exhibition as free text and nothing else, so none of Houzs Century's 2,946
// orders could say which FAIR it was written at. The picker replaces that field
// with a list of real events — one row per place + organizer — and the server
// re-derives the brand booth from the order's own lines. There is no free-text
// venue anywhere in the flow: *"dont let them write in manual, third option just
// pick others"*, and Others is a second PICK from the company's venue master.
//
//   GET  /fair-options          the dropdown, for one order date
//   GET  /fair-default          the keyer's fair a new order starts with
//   POST /fair-booth            whether the form must ask which booth of a picked event
//   GET  /fair-pending          orders with no fair link a person should see
//   GET  /fair-pending/count    how many — the sidebar badge
//   GET  /fair-checks           linked orders to check: venue differs / Sales Attending
//                               / an evening report puts them at another fair
//   POST /fair-transfer         a person moves orders to their fair, one or many
//   POST /:docNo/fair           a person settles one of them
//   GET  /active-venue          the rep's bound venue (moved here, unchanged)
//
// The RULE is in scm/lib/fair-options.ts (pure, tested); the SQL is in
// scm/lib/fair-binding.ts. This file only wires them to HTTP.
// ----------------------------------------------------------------------------

import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { activeCompanySql, scopeToCompany, activeCompanyId, requireActiveCompanyId } from '../lib/companyScope';
import { badgeCountViaSql, countSql } from '../lib/badge-counts-sql';
import { todayMyt } from '../lib/my-time';
import {
  editFairKeyerId,
  fairBoothQuestion,
  keyerFairDefaultFor,
  loadAllFairs,
  loadFairsInWindow,
  loadFairsAtVenue,
  loadVenueMaster,
  type FairConfirmSb,
  type FairDb,
} from '../lib/fair-binding';
import { allFairOptions, buildFairOptions, companyUsesKeyerFair, editFairPick, fairMissingMessage, isPickableFair } from '../lib/fair-options';
import { deriveHeaderBrandingFromLines, loadHeaderBrandList } from '../lib/derive-line-branding';
import { countFairPending, FAIR_PENDING_COUNT_SQL, loadFairPending } from '../lib/fair-pending';
import { loadFairPutAside, NOT_PUT_ASIDE, setFairPutAside } from '../lib/fair-put-aside';
import { loadFairChecks } from '../lib/fair-checks';
import { fairStateOf, recordFairChange } from '../lib/fair-audit';
import { canReassignFair, FAIR_REASSIGN_REFUSAL } from '../lib/fair-reassign';
import { FAIR_TRANSFER_MAX, fairTransferItemsOf, transferFairDay, transferOrdersToFairs } from '../lib/fair-transfer';
import {
  resolveVenueBinding,
  loadVenueBindingInputs,
  type VenueBindingSb,
} from '../lib/venue-binding';
import { applySoScope, resolveCallerStaffId } from '../lib/salesScope';
import { salesRepScopeIds } from '../lib/so-self-scope';
import type { Env, Variables } from '../env';

export const mfgSoFairs = new Hono<{ Bindings: Env; Variables: Variables }>();

mfgSoFairs.use('*', supabaseAuth);

function orderDate(raw: string | undefined): string {
  return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : todayMyt();
}

mfgSoFairs.get('/fair-options', async (c) => {
  const soDate = orderDate(c.req.query('date'));
  const empty = { date: soDate, running: [], earlier: [], venues: [] };
  try {
    const db = c.env.DB as unknown as FairDb;
    const [fairs, venues] = await Promise.all([
      loadFairsInWindow(db, activeCompanySql(c, 'p.company_id'), soDate),
      loadVenueMaster(db, activeCompanySql(c)),
    ]);
    const groups = buildFairOptions(fairs, soDate);
    return c.json({ date: soDate, running: groups.running, earlier: groups.earlier, venues });
  } catch {
    return c.json(empty);
  }
});

/**
 * GET /mfg-sales-orders/fair-options/all
 *
 * Every pickable fair of the company, at any place and on any date, newest
 * first — for the people who settle links on Fair Links (owner 2026-10-21: 「我
 * 这里link fair 要可以选完全部fair」). Finance or PMS only, as linking; the
 * order form never asks. One read for the whole page, not one per order date.
 * A failed read is an error: the page then offers the order's own place only.
 */
mfgSoFairs.get('/fair-options/all', async (c) => {
  if (!canReassignFair(c)) return c.json({ error: 'forbidden', reason: FAIR_REASSIGN_REFUSAL }, 403);
  try {
    const rows = await loadAllFairs(c.env.DB as unknown as FairDb, activeCompanySql(c, 'p.company_id'));
    return c.json({ fairs: allFairOptions(rows) });
  } catch {
    return c.json({ error: 'fair_options_read_failed', fairs: [] }, 500);
  }
});

/**
 * GET /mfg-sales-orders/fair-default?date=YYYY-MM-DD
 *
 * The fair a NEW typed order starts with: the fair of the person KEYING it —
 * running today, else the latest one they stood at within the dropdown's window
 * (owner 2026-10-19, the boss's rule; the rule is fair-options.ts::
 * keyerFairDefault). `event` is a row of GET /fair-options, so the picker lights
 * it up and the operator can change it like any pick.
 *
 * With no event, `why` says why and `whyMessage` is the sentence the save is
 * refused with — the same `fairMissingMessage` /validate and the create use, so
 * the hint and the refusal cannot word it differently.
 *
 * Only for companies on the keyer rule (Houzs); the others answer nothing and
 * their forms keep the place default from /active-venue. Never an error status:
 * a broken default is "nothing to fill in", and the operator still picks.
 */
mfgSoFairs.get('/fair-default', async (c) => {
  const soDate = orderDate(c.req.query('date'));
  const none = { date: soDate, event: null, how: null, why: null, whyMessage: null };
  if (!companyUsesKeyerFair(c.get('companyCode'))) return c.json(none);
  const hu = c.get('houzsUser');
  const found = await keyerFairDefaultFor({
    db: c.env.DB as unknown as FairDb,
    companySql: activeCompanySql(c, 'p.company_id'),
    userId: hu?.id != null ? Number(hu.id) : NaN,
    orderDate: soDate,
  });
  return c.json({ date: soDate, ...found, whyMessage: found.why ? fairMissingMessage(found.why) : null });
});

/**
 * POST /mfg-sales-orders/fair-booth
 * body: { fairVenue, fairOrganizer, fairStart, fairEnd, docNo? , items? }
 *
 * Whether the SO form shows a Booth pick under Fair (owner 2026-10-27, HC-0161:
 * only when the system cannot tell which booth of the picked event the order is
 * for). The answer is the save's own rule — the brand's booth, then the keyer's
 * — so the form asks exactly when the save would link nothing.
 *
 *   - An EDIT (`docNo`): the order's stored brand and its keyer (the scanner on
 *     a scan, else the caller), as the header PATCH reads them. An order already
 *     linked to a booth of that event is not asked again (Fair Links moves it).
 *   - A NEW order: the brand its `items` would be stamped with, keyed by the caller.
 *
 * Houzs only (the keyer rule). Never an error status: a failed read asks
 * nothing, and the save and Fair Links still settle it.
 */
mfgSoFairs.post('/fair-booth', async (c) => {
  const none = { ask: false, booths: [], message: null };
  if (!companyUsesKeyerFair(c.get('companyCode'))) return c.json(none);
  try {
    const body = (await c.req.json()) as Record<string, unknown>;
    const pick = editFairPick(body, null);
    if (!pick) return c.json(none);
    const sb = c.get('supabase');
    const callerId = Number(c.get('houzsUser')?.id ?? NaN);
    const docNo = typeof body.docNo === 'string' ? body.docNo.trim() : '';
    let brand: string | null;
    let keyerId = callerId;
    let linkedId: number | null = null;
    if (docNo) {
      const head = await scopeToCompany(sb.from('mfg_sales_orders').select('branding, project_id').eq('doc_no', docNo), c).maybeSingle();
      if (head.error || !head.data) return c.json(none);
      const stored = head.data as { branding?: unknown; project_id?: unknown };
      brand = typeof stored.branding === 'string' ? stored.branding : null;
      linkedId = stored.project_id == null ? null : Number(stored.project_id);
      keyerId = await editFairKeyerId({ sb: sb as unknown as FairConfirmSb, scope: (q) => scopeToCompany(q, c), docNo, editorId: callerId });
    } else {
      const items = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
      const rows = items.map((it) => ({
        item_code: typeof it.itemCode === 'string' ? it.itemCode : null,
        item_group: typeof it.itemGroup === 'string' ? it.itemGroup : null,
      }));
      brand = await deriveHeaderBrandingFromLines(sb, rows, activeCompanyId(c) ?? null, await loadHeaderBrandList(c));
    }
    const q = await fairBoothQuestion({
      db: c.env.DB as unknown as FairDb, companySql: activeCompanySql(c, 'p.company_id'),
      event: { venue: pick.venue, organizer: pick.organizer, startDate: pick.picked.startDate, endDate: pick.picked.endDate },
      brand, keyerId,
    });
    return c.json(q.booths.some((b) => b.projectId === linkedId) ? none : q);
  } catch {
    return c.json(none);
  }
});

/**
 * GET /mfg-sales-orders/fair-pending?limit=200
 *
 * Every order with no fair link that a person should look at — the "Fair Links
 * to Settle" page. The reasons stay apart on the screen — see the `fair_match`
 * column comment (mig 20260913T1900):
 *
 *   PENDING    the fair is not in PMS yet. Usually resolves itself when it is.
 *   AMBIGUOUS  two booths fit. Only a person knows which.
 *   UNMATCHED  the order's brand has no booth at that event. Usually a missing
 *              brand on the SKU rather than a wrong venue.
 *   NO_FAIR    the salesperson ticked "No fair" (owner 2026-10-19: listed too).
 *   NULL       no verdict — listed only from 1 September 2026, when Houzs
 *              opened its books in the ERP; the AutoCount years stay out.
 *
 * Which orders, exactly, is scm/lib/fair-pending.ts — shared with the count the
 * sidebar badge shows, so the two cannot disagree.
 */
mfgSoFairs.get('/fair-pending', async (c) => {
  const sb = c.get('supabase');
  const limitRaw = Number(c.req.query('limit'));
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 200;
  try {
    const repIds = await salesRepScopeIds(c);
    const scope = <Q>(q: Q): Q => applySoScope(scopeToCompany(q, c), repIds);
    /* With the orders a person PUT ASIDE (owner 2026-10-21), for the page's
       folded group at the bottom. */
    const [res, aside] = await Promise.all([loadFairPending(sb, scope, limit), loadFairPutAside(sb, scope, limit)]);
    if (!res.ok || !aside.ok) return c.json({ error: 'fair_pending_read_failed', rows: [] }, 500);
    return c.json({ rows: res.rows, putAside: aside.rows });
  } catch {
    return c.json({ error: 'fair_pending_read_failed', rows: [] }, 500);
  }
});

/**
 * POST /mfg-sales-orders/:docNo/fair-put-aside   { aside: boolean }
 *
 * Put an order aside on Fair Links, or bring it back (owner 2026-10-21: 「还有
 * 一些我看了是 service 要 put aside 的」). Put aside, it leaves every group and
 * the menu's count; the order's History records who and when. Finance or PMS
 * only, as linking (scm/lib/fair-put-aside.ts).
 */
mfgSoFairs.post('/:docNo/fair-put-aside', async (c) => {
  if (!canReassignFair(c)) return c.json({ error: 'forbidden', reason: FAIR_REASSIGN_REFUSAL }, 403);
  let body: { aside?: unknown };
  try {
    body = (await c.req.json()) as { aside?: unknown };
  } catch {
    return c.json({ error: 'bad_json' }, 400);
  }
  if (typeof body.aside !== 'boolean') return c.json({ error: 'bad_aside', reason: 'Send aside: true to put the order aside, false to bring it back.' }, 400);
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const user = c.get('user');
  try {
    const res = await setFairPutAside({
      sb: c.get('supabase'),
      companyId: company.companyId,
      docNo: c.req.param('docNo'),
      aside: body.aside,
      actorId: user.id,
      actorName: (user.user_metadata as { name?: string } | undefined)?.name ?? c.get('houzsUser')?.name ?? null,
    });
    if (!res.ok) return c.json({ error: res.reason }, res.reason === 'not_found' ? 404 : 500);
    return c.json({ ok: true, changed: res.changed });
  } catch {
    return c.json({ error: 'fair_put_aside_failed' }, 500);
  }
});

/**
 * GET /mfg-sales-orders/fair-pending/count
 *
 * How many orders the page above lists — the red number on its sidebar entry
 * (owner 2026-10-19: 「先做 Fair links to settle 菜单」). A failed read answers
 * an error, never 0: the badge then shows nothing rather than "all settled".
 */
mfgSoFairs.get('/fair-pending/count', async (c) => {
  const repIds = await salesRepScopeIds(c);
  // The red number is for whoever has the work: a sales person their own orders, otherwise only who may settle.
  if (!repIds && !canReassignFair(c)) return c.json({ count: 0 });
  const viaSql = repIds ? null : await badgeCountViaSql(c, (sql, co) => countSql(sql, FAIR_PENDING_COUNT_SQL, co));
  if (viaSql != null) return c.json({ count: viaSql });
  try {
    const res = await countFairPending(c.get('supabase'), (q) => applySoScope(scopeToCompany(q, c), repIds));
    if (!res.ok) return c.json({ error: 'fair_pending_count_failed' }, 500);
    return c.json({ count: res.count });
  } catch {
    return c.json({ error: 'fair_pending_count_failed' }, 500);
  }
});

/**
 * GET /mfg-sales-orders/fair-checks
 *
 * The LINKED orders the same page lists in two groups of their own (owner
 * 2026-10-19): 要查 — the venue on the order is not where it was placed — and
 * 等加人 — a scan whose scanner is not on its booth's Sales Attending. Read as
 * the order and PMS stand now; scm/lib/fair-checks.ts has the rules. A failed
 * read is an error, never "nothing to check".
 */
mfgSoFairs.get('/fair-checks', async (c) => {
  const repIds = await salesRepScopeIds(c);
  const res = await loadFairChecks({
    sb: c.get('supabase'),
    db: c.env.DB as unknown as FairDb,
    companySql: activeCompanySql(c, 'p.company_id'),
    scope: (q) => applySoScope(scopeToCompany(q, c), repIds),
  });
  if (!res.ok) return c.json({ error: 'fair_checks_read_failed', rows: [] }, 500);
  return c.json({ rows: res.rows });
});

/**
 * POST /mfg-sales-orders/fair-transfer   { items: [{ docNo, projectId }] }
 *
 * Move orders to the project they belong to — one, a ticked few, or all of a
 * list at one click (owner 2026-10-20: 「做成 manual bulk transfer」, 「也要支持一
 * 键按钮转」). The Fair, the Venue and the Fair Day move together, with a
 * History row each (scm/lib/fair-transfer.ts). Finance or PMS only, as the
 * settle route below. Answers per order: one that cannot move says why and the
 * rest still move.
 */
mfgSoFairs.post('/fair-transfer', async (c) => {
  if (!canReassignFair(c)) return c.json({ error: 'forbidden', reason: FAIR_REASSIGN_REFUSAL }, 403);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'bad_json' }, 400);
  }
  const items = fairTransferItemsOf(body);
  if (!items) {
    return c.json({ error: 'bad_items', reason: `Send 1 to ${FAIR_TRANSFER_MAX} orders, each with its docNo and the projectId to move it to.` }, 400);
  }
  const company = requireActiveCompanyId(c);
  if (!company.ok) return c.json(company.refusal, 409);
  const user = c.get('user');
  try {
    const results = await transferOrdersToFairs({
      sb: c.get('supabase'),
      db: c.env.DB as unknown as FairDb,
      companySql: activeCompanySql(c, 'p.company_id'),
      companyId: company.companyId,
      items,
      actorId: user?.id ?? null,
      actorName: (user?.user_metadata as { name?: string } | undefined)?.name ?? c.get('houzsUser')?.name ?? null,
    });
    return c.json({ results, moved: results.filter((r) => r.ok).length });
  } catch {
    return c.json({ error: 'fair_transfer_failed' }, 500);
  }
});

mfgSoFairs.post('/:docNo/fair', async (c) => {
  /* Finance or PMS only (owner 2026-10-16) — scm/lib/fair-reassign.ts. */
  if (!canReassignFair(c)) return c.json({ error: 'forbidden', reason: FAIR_REASSIGN_REFUSAL }, 403);
  const sb = c.get('supabase');
  const docNo = c.req.param('docNo');
  let body: { projectId?: unknown };
  try {
    body = (await c.req.json()) as { projectId?: unknown };
  } catch {
    return c.json({ error: 'bad_json' }, 400);
  }

  const raw = body.projectId;
  const projectId = raw == null ? null : Number(raw);
  if (projectId != null && !Number.isInteger(projectId)) {
    return c.json({ error: 'bad_project_id' }, 400);
  }

  const { data: so, error: soErr } = await scopeToCompany(
    sb.from('mfg_sales_orders').select('doc_no, so_date, venue, fair_date, project_id, fair_match').eq('doc_no', docNo),
    c,
  ).maybeSingle();
  if (soErr) return c.json({ error: 'so_read_failed' }, 500);
  if (!so) return c.json({ error: 'not_found' }, 404);

  const soDate = String((so as Record<string, unknown>).so_date ?? '').slice(0, 10) || todayMyt();
  const venueBefore = ((so as Record<string, unknown>).venue as string | null) ?? null;
  const fairDayBefore = String((so as Record<string, unknown>).fair_date ?? '').slice(0, 10) || null;
  /* LINKING MOVES THE VENUE AND THE FAIR DAY WITH THE FAIR, as a transfer does
     (owner 2026-10-22: 「我link 不到」 — HC-SO-2609-388 was linked to the MLE fair
     at PENANG WATERFRONT but kept AEON BUKIT MERTAJAM, so "venue differs" listed
     it again and the link looked lost). The old place stays in History. */
  let moved: { venue: string; fairDate: string | null } | null = null;

  if (projectId != null) {
    const rows = await c.env.DB.prepare(
      `SELECT p.id AS id, p.venue AS venue, p.organizer AS organizer, p.brand AS brand,
              p.start_date AS startdate, p.end_date AS enddate, p.status AS status
         FROM projects p
        WHERE p.id = ?${activeCompanySql(c, 'p.company_id')}`,
    )
      .bind(projectId)
      .all<Record<string, unknown>>();
    const row = rows.results[0] as Record<string, unknown> | undefined;
    if (!row) return c.json({ error: 'fair_not_found' }, 404);
    const fair = {
      projectId,
      venue: (row.venue as string | null) ?? null,
      organizer: (row.organizer as string | null) ?? null,
      brand: (row.brand as string | null) ?? null,
      startDate: ((row.startdate ?? row.start_date) as string | null) ?? null,
      endDate: ((row.enddate ?? row.end_date) as string | null) ?? null,
      status: (row.status as string | null) ?? null,
    };
    if (!isPickableFair(fair)) return c.json({ error: 'fair_cancelled_or_incomplete' }, 409);
    /* THE "WAS IT RUNNING THAT DAY" REFUSAL IS GONE (owner 2026-09-19).
       It used to answer 409 `fair_not_running_on_so_date` here. The intent was
       right — an order attributed to a fair that was not on is invisible once
       written — but the rule was enforced against the wrong date. `so_date` is
       the day the order was KEYED, and the New Sales Order form has no date
       field at all, so it is always the day of keying. The owner writes orders
       up after the fact — *"我可能是下个星期，才开给上个星期 event 的 sales
       order"* — which made this screen refuse every one of them. A person
       settling a fair link BY HAND, on a screen that exists for nothing else,
       was told no because a date the form never let them set disagreed.
       The period is now part of the pick rather than a veto over it: the row
       names its event, and an order dated outside that event's run is still
       recorded against it. Such an order stays visible — `so_date` against the
       project's own start/end says so at any time, with no flag to keep in
       step — so a report can find them without this route having to guess. */
    const period = { startDate: String(fair.startDate ?? '').slice(0, 10), endDate: fair.endDate ? String(fair.endDate).slice(0, 10) : null };
    moved = { venue: (fair.venue ?? '').trim(), fairDate: transferFairDay(period, null, fairDayBefore) };
  }

  const { error: updErr } = await scopeToCompany(
    sb
      .from('mfg_sales_orders')
      .update({
        project_id: projectId,
        fair_match: projectId == null ? 'AMBIGUOUS' : 'PICKED',
        ...(moved ? { venue: moved.venue, venue_source: 'PMS', fair_date: moved.fairDate, ...NOT_PUT_ASIDE } : {}),
      })
      .eq('doc_no', docNo),
    c,
  );
  if (updErr) return c.json({ error: 'fair_update_failed' }, 500);

  const user = c.get('user');
  await recordFairChange({
    sb, db: c.env.DB as unknown as FairDb, companySql: activeCompanySql(c, 'p.company_id'), docNo,
    before: fairStateOf(so as Record<string, unknown>),
    after: { projectId, fairMatch: projectId == null ? 'AMBIGUOUS' : 'PICKED' },
    how: 'settle', actorId: user?.id ?? null,
    actorName: (user?.user_metadata as { name?: string } | undefined)?.name ?? c.get('houzsUser')?.name ?? null,
    ...(moved ? {
      also: [
        { field: 'venue', from: venueBefore, to: moved.venue },
        { field: 'fairDate', from: fairDayBefore, to: moved.fairDate },
      ],
    } : {}),
  });

  return c.json({ ok: true, docNo, projectId, companyId: activeCompanyId(c) ?? null });
});
mfgSoFairs.get('/active-venue', async (c) => {
  const hu = c.get('houzsUser');
  const uid = hu?.id != null ? Number(hu.id) : NaN;
  const dateRaw = c.req.query('date');
  const soDate =
    typeof dateRaw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateRaw)
      ? dateRaw.slice(0, 10)
      : todayMyt();
  const EMPTY = {
    venueId: null, venueName: null, projectName: null,
    source: null, projectId: null, showroomName: null,
  };
  if (!Number.isFinite(uid)) return c.json(EMPTY);
  try {
    const sb = c.get('supabase');
    const staffId = await resolveCallerStaffId(sb, uid);
    const { pmsCandidates, showroom } = await loadVenueBindingInputs({
      db: c.env.DB, sb: sb as unknown as VenueBindingSb, userId: uid, staffId,
    });
    const binding = resolveVenueBinding({ soDate, pmsCandidates, showroom });
    if (!binding.venueName) return c.json(EMPTY);

    let venueId: string | null = null;
    try {
      const row = await c.env.DB.prepare(
        `SELECT id FROM project_venues
          WHERE lower(trim(name)) = lower(trim(?)) AND active = 1${activeCompanySql(c)} LIMIT 1`,
      )
        .bind(binding.venueName)
        .first<{ id?: number | null }>();
      venueId = row?.id != null ? String(row.id) : null;
    } catch {
      venueId = null;
    }
    return c.json({
      venueId,
      venueName: binding.venueName,
      projectName: binding.projectName,
      projectId: binding.projectId,
      source: binding.source,
      showroomName: showroom && binding.source === 'SHOWROOM' ? showroom.warehouseName : null,
    });
  } catch {
    return c.json(EMPTY);
  }
});


