
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from './companyScope';
import { recordEntityAudit } from './entity-audit';
import { rackSplitError, rackSplitPostError, rackSplitTotal, type RackSplit } from '../shared/rack-split';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export type SplitRow = { grn_item_id: string; rack_id: string; qty: number };
export type PlacementLine = {
  id: string;
  rack_id: string | null;
  item_code: string;
  material_name: string | null;
  qty_accepted: number | null;
  /** The line's stock variant; '' when the product has none. */
  variant_key?: string;
};
export type Placement = { rack_id: string; item_code: string; variant_key: string; material_name: string | null; qty: number };

function splitsByLine(rows: ReadonlyArray<SplitRow>): Map<string, RackSplit[]> {
  const out = new Map<string, RackSplit[]>();
  for (const r of rows) {
    const list = out.get(r.grn_item_id) ?? [];
    list.push({ rackId: r.rack_id, qty: r.qty });
    out.set(r.grn_item_id, list);
  }
  return out;
}

/** Where a posted GRN's goods go: a line's split rows when it has any, else
 *  its single rack holding everything accepted. */
export function planGrnPlacements(lines: ReadonlyArray<PlacementLine>, rows: ReadonlyArray<SplitRow>): Placement[] {
  const byLine = splitsByLine(rows);
  const out: Placement[] = [];
  for (const l of lines) {
    const accepted = l.qty_accepted ?? 0;
    if (accepted <= 0) continue;
    const splits = byLine.get(l.id) ?? [];
    if (splits.length > 0) {
      for (const s of splits) out.push({ rack_id: s.rackId, item_code: l.item_code, variant_key: l.variant_key ?? '', material_name: l.material_name, qty: s.qty });
    } else if (l.rack_id) {
      out.push({ rack_id: l.rack_id, item_code: l.item_code, variant_key: l.variant_key ?? '', material_name: l.material_name, qty: accepted });
    }
  }
  return out;
}

/** The first line whose split does not add up, as the operator should read it. */
export function splitPostProblem(lines: ReadonlyArray<PlacementLine>, rows: ReadonlyArray<SplitRow>): string | null {
  const byLine = splitsByLine(rows);
  for (const l of lines) {
    const err = rackSplitPostError(l.qty_accepted ?? 0, byLine.get(l.id) ?? []);
    if (err) return `${l.item_code}: ${err} Fix its racks before posting.`;
  }
  return null;
}

async function readSplitRows(sb: any, itemIds: string[], companyId: number): Promise<{ rows: SplitRow[]; error: unknown }> {
  if (itemIds.length === 0) return { rows: [], error: null };
  const { data, error } = await scopeToCompanyId(sb.from('grn_item_racks')
    .select('grn_item_id, rack_id, qty').in('grn_item_id', itemIds), companyId);
  return { rows: (data ?? []) as SplitRow[], error };
}

/** Pre-post check for PATCH /grns/:id/post. Fails closed: an unreadable split
 *  refuses rather than posting goods onto the wrong shelves. */
export async function grnRackSplitPostRefusal(
  sb: any, grnId: string, companyId: number,
): Promise<{ status: 409 | 503; body: { error: string; message: string } } | null> {
  const { data: lines, error } = await scopeToCompanyId(sb.from('grn_items')
    .select('id, rack_id, item_code, material_name, qty_accepted').eq('grn_id', grnId), companyId);
  if (error) return { status: 503, body: { error: 'rack_split_unreadable', message: 'Could not check the line racks. Try again.' } };
  const list = (lines ?? []) as PlacementLine[];
  const split = await readSplitRows(sb, list.map((l) => l.id), companyId);
  if (split.error) return { status: 503, body: { error: 'rack_split_unreadable', message: 'Could not check the line racks. Try again.' } };
  const problem = splitPostProblem(list, split.rows);
  return problem ? { status: 409, body: { error: 'rack_split_incomplete', message: problem } } : null;
}

/**
 * Keep a DRAFT GRN line's rack split from going stale when its qty_accepted
 * changes. A split that no longer matches the accepted qty silently blocks
 * posting with a confusing message, and in the single-rack case the stale qty is
 * invisible in the line's quick-view (production GRN HC-GRN-2612-001).
 *
 *   - one split row  -> follow the new accepted qty (one rack is unambiguous);
 *   - several rows that no longer add up, or one row with nothing left accepted
 *     -> clear the split and null grn_items.rack_id, forcing a deliberate
 *        re-split rather than guessing a redistribution;
 *   - no split rows  -> nothing to do.
 *
 * company_id predicate kept on every read and write (service-role bypasses RLS).
 * Returns a short note for the edit's audit trail, or an error to surface.
 */
export async function reconcileLineRacksOnQtyChange(
  sb: any,
  params: { grnItemId: string; newQtyAccepted: number; companyId: number },
): Promise<{ note: string | null; error: unknown | null }> {
  const { grnItemId, newQtyAccepted, companyId } = params;
  const { rows, error } = await readSplitRows(sb, [grnItemId], companyId);
  if (error) return { note: null, error };
  if (rows.length === 0) return { note: null, error: null };

  if (rows.length === 1 && newQtyAccepted > 0) {
    const { error: upErr } = await scopeToCompanyId(
      sb.from('grn_item_racks').update({ qty: newQtyAccepted }).eq('grn_item_id', grnItemId),
      companyId,
    );
    if (upErr) return { note: null, error: upErr };
    return { note: `racks reconciled: one rack now holds ${newQtyAccepted}`, error: null };
  }

  const total = rackSplitTotal(rows.map((r) => ({ rackId: r.rack_id, qty: r.qty })));
  if (rows.length > 1 && total === newQtyAccepted) return { note: null, error: null };

  const { error: delErr } = await scopeToCompanyId(
    sb.from('grn_item_racks').delete().eq('grn_item_id', grnItemId), companyId,
  );
  if (delErr) return { note: null, error: delErr };
  const { error: nullErr } = await scopeToCompanyId(
    sb.from('grn_items').update({ rack_id: null }).eq('id', grnItemId), companyId,
  );
  if (nullErr) return { note: null, error: nullErr };
  return { note: 'racks reconciled: split cleared, re-split before posting', error: null };
}

export async function getGrnItemRacksHandler(c: Ctx) {
  const grnId = c.req.param('id') as string;
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase') as any;
  const { data: grn, error: grnErr } = await scopeToCompanyId(sb.from('grns').select('id').eq('id', grnId), co.companyId).maybeSingle();
  if (grnErr) return c.json({ error: 'lookup_failed', reason: grnErr.message }, 500);
  if (!grn) return c.json(NOT_THIS_COMPANY, 404);
  const { data: lines, error: lineErr } = await scopeToCompanyId(sb.from('grn_items').select('id').eq('grn_id', grnId), co.companyId);
  if (lineErr) return c.json({ error: 'lookup_failed', reason: lineErr.message }, 500);
  const split = await readSplitRows(sb, (lines ?? []).map((l: { id: string }) => l.id), co.companyId);
  if (split.error) return c.json({ error: 'lookup_failed' }, 500);
  return c.json({ racks: split.rows.map((r) => ({ grnItemId: r.grn_item_id, rackId: r.rack_id, qty: r.qty })) });
}

export async function putGrnItemRacksHandler(c: Ctx) {
  const grnId = c.req.param('id') as string;
  const itemId = c.req.param('itemId') as string;
  let body: { racks?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!Array.isArray(body.racks)) return c.json({ error: 'racks_required', message: 'Send the racks as a list.' }, 400);
  const splits: RackSplit[] = body.racks.map((r: any) => ({ rackId: typeof r?.rackId === 'string' ? r.rackId : '', qty: Number(r?.qty) }));

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase') as any;

  const { data: grn, error: grnErr } = await scopeToCompanyId(sb.from('grns')
    .select('id, grn_number, status, warehouse_id').eq('id', grnId), co.companyId).maybeSingle();
  if (grnErr) return c.json({ error: 'lookup_failed', reason: grnErr.message }, 500);
  if (!grn) return c.json(NOT_THIS_COMPANY, 404);
  if (String(grn.status).toUpperCase() !== 'DRAFT') {
    return c.json({ error: 'grn_not_draft',
      message: 'Racks can be split while the GRN is a draft. Move posted goods on the rack board.' }, 409);
  }
  const { data: line, error: lineErr } = await scopeToCompanyId(sb.from('grn_items')
    .select('id, item_code, qty_accepted').eq('id', itemId).eq('grn_id', grnId), co.companyId).maybeSingle();
  if (lineErr) return c.json({ error: 'lookup_failed', reason: lineErr.message }, 500);
  if (!line) return c.json({ error: 'not_found' }, 404);

  const invalid = rackSplitError(Number(line.qty_accepted ?? 0), splits);
  if (invalid) return c.json({ error: 'invalid_rack_split', message: invalid }, 400);

  const rackIds = splits.map((s) => s.rackId);
  const { data: rackList, error: rackErr } = rackIds.length
    ? await scopeToCompanyId(sb.from('warehouse_racks').select('id, rack, warehouse_id').in('id', rackIds), co.companyId)
    : { data: [], error: null };
  if (rackErr) return c.json({ error: 'lookup_failed', reason: rackErr.message }, 500);
  const racks = new Map<string, { id: string; rack: string; warehouse_id: string }>((rackList ?? []).map((r: any) => [r.id, r]));
  for (const id of rackIds) {
    const rack = racks.get(id);
    if (!rack) return c.json({ error: 'rack_not_found', message: 'That rack does not exist.' }, 404);
    if (grn.warehouse_id && rack.warehouse_id !== grn.warehouse_id) {
      return c.json({ error: 'rack_wrong_warehouse', message: `Rack ${rack.rack} is not in this GRN's receive-into warehouse.` }, 400);
    }
  }

  const { error: delErr } = await scopeToCompanyId(sb.from('grn_item_racks').delete().eq('grn_item_id', itemId), co.companyId);
  if (delErr) return c.json({ error: 'update_failed', reason: delErr.message }, 500);
  if (splits.length > 0) {
    const actor = c.get('houzsUser');
    const { error: insErr } = await sb.from('grn_item_racks').insert(splits.map((s) => ({
      company_id: co.companyId, grn_item_id: itemId, rack_id: s.rackId, qty: s.qty,
      created_by: actor?.id != null ? String(actor.id) : null,
    })));
    if (insErr) return c.json({ error: 'update_failed', reason: insErr.message }, 500);
  }
  const single = splits.length === 1 ? splits[0].rackId : null;
  const { error: upErr } = await scopeToCompanyId(sb.from('grn_items').update({ rack_id: single }).eq('id', itemId), co.companyId);
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);

  const summary = splits.map((s) => `${racks.get(s.rackId)?.rack ?? '?'} x${s.qty}`).join(', ') || 'none';
  await recordEntityAudit(sb, {
    entityType: 'GRN',
    entityId: grnId,
    entityDocNo: grn.grn_number,
    action: 'UPDATE',
    actor: c.get('houzsUser'),
    companyId: co.companyId,
    statusSnapshot: grn.status,
    note: `Line racks set: ${line.item_code} -> ${summary}`,
  });
  return c.json({ ok: true });
}
