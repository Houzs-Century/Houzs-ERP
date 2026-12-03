// Owner 2026-12-03: when a PO or an SO line changes its specification, ask
// whether the linked document should change too, and say that the goods will
// not match if it does not. Stock matches an SO line by item code plus the
// canonical variant key, so that pair is what "the same spec" means here.

import type { Context } from 'hono';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildVariantSummary } from '../shared';
import { canonicalVariantKey, computeVariantKey, VARIANT_SPEC_FIELDS, type VariantAttrs } from '../shared/variant-key';
import { canonicalizeVariants } from '../shared/so-variant-rule';
import { houzsOwns2990, isMirroredDocNo, MIRRORED_SO_READONLY, scopeToCompanyId } from './companyScope';
import { readSoLineFreeze, soLineWriteRefusal, type SoLineFreezeRead } from './downstream-lock';
import { migratedSoReadonlyState, soIsMigrated } from './migrated-so-readonly';
import { SO_LINK_DEAD_STATUSES } from './release-so-po-allocations';
import { chunkIn } from './paginate-all';
import { recordSoAudit } from './so-audit';
import { soLineFieldChanges } from './so-line-audit-diff';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client every SCM lib passes around
type Sb = SupabaseClient<any, any, any>;

export type SpecLine = {
  item_code: string | null;
  item_group: string | null;
  variants: Record<string, unknown> | null;
};

const asVariants = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function specIdentity(l: SpecLine): string {
  const key = canonicalVariantKey(computeVariantKey(l.item_group, asVariants(l.variants) as VariantAttrs | null));
  return `${String(l.item_code ?? '').trim()}#${key}`;
}

export const sameSpec = (a: SpecLine, b: SpecLine): boolean => specIdentity(a) === specIdentity(b);

const DISPLAY_ONLY_KEYS = ['fabricSupplierCode', 'fabricSupplierCodeOf'];

export function specText(l: SpecLine): string {
  const v = { ...(asVariants(l.variants) ?? {}) };
  for (const k of DISPLAY_ONLY_KEYS) delete v[k];
  return buildVariantSummary(String(l.item_group ?? ''), v) || 'No options';
}

const SPEC_COPY_KEYS: readonly string[] = [...VARIANT_SPEC_FIELDS, 'fabricLabel', 'colourLabel', 'specialChoices'];

const isBlank = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

export function soVariantsFollowingPo(
  soVariants: Record<string, unknown> | null,
  poVariants: Record<string, unknown> | null,
  soGroup: string | null,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(soVariants ?? {}) };
  const po = poVariants ?? {};
  for (const k of SPEC_COPY_KEYS) {
    if (isBlank(po[k])) delete next[k];
    else next[k] = po[k];
  }
  return canonicalizeVariants(soGroup, next);
}

export type LinkedSoDecision = 'update' | 'keep';

export function parseLinkedSoDecision(v: unknown): LinkedSoDecision | null {
  return v === 'update' || v === 'keep' ? v : null;
}

type SoLineRow = SpecLine & {
  id: string;
  doc_no: string;
  description: string | null;
  description2: string | null;
  cancelled: boolean | null;
};

export type LinkedSoLine = {
  soItemId: string;
  soDocNo: string;
  itemCode: string;
  description: string | null;
  link: 'direct' | 'allocation';
  soSpec: string;
  poSpec: string;
  canUpdate: boolean;
  blockedReason: string | null;
};

export type LinkedSoLineRead = LinkedSoLine & { row: SoLineRow };

/** Why an SO document cannot be written from here (2990-mirrored, migrated read-only), or null. */
export type DocLockReason = (docNo: string) => Promise<string | null>;

export async function soDocLockReason(c: Context, sb: Sb, docNo: string): Promise<string | null> {
  if (isMirroredDocNo(docNo) && !houzsOwns2990(c.env as { HOUZS_OWNS_2990?: string } | undefined)) {
    return MIRRORED_SO_READONLY.message;
  }
  const migrated = await soIsMigrated(
    (d) => sb.from('mfg_sales_orders').select('doc_no, linked_ac_docno').eq('doc_no', d).maybeSingle(),
    docNo,
  );
  const state = await migratedSoReadonlyState(c, docNo, migrated);
  return state.locked ? (state.reason ?? 'This Sales Order is read-only.') : null;
}

const COMBO_KEYS = ['sofaAccessoryGroupKey', 'sofaComboIncluded'];

/** The live SO lines this PO line is linked to (its `so_item_id` and its
 *  allocation slices) whose spec would differ from `nextPo`, each with whether
 *  it can follow. A failed read is a failure, never an empty list. */
export async function linkedSoLinesDiffering(
  sb: Sb,
  args: { companyId: number; poItemId: string; soItemId: string | null; nextPo: SpecLine; docLock: DocLockReason },
): Promise<{ ok: true; lines: LinkedSoLineRead[] } | { ok: false; reason: string }> {
  const { data: slices, error: sliceErr } = await sb.from('purchase_order_item_allocations')
    .select('so_item_id').eq('purchase_order_item_id', args.poItemId);
  if (sliceErr) return { ok: false, reason: `purchase_order_item_allocations: ${sliceErr.message}` };

  const linkOf = new Map<string, 'direct' | 'allocation'>();
  for (const s of slices as Array<{ so_item_id: string | null }>) {
    if (s.so_item_id) linkOf.set(s.so_item_id, 'allocation');
  }
  if (args.soItemId) linkOf.set(args.soItemId, 'direct');
  if (linkOf.size === 0) return { ok: true, lines: [] };

  const { data: lineRows, error: lineErr } = await scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, doc_no, item_code, item_group, variants, description, description2, cancelled')
    .in('id', [...linkOf.keys()]), args.companyId);
  if (lineErr) return { ok: false, reason: `mfg_sales_order_items: ${lineErr.message}` };
  const live = (lineRows as SoLineRow[]).filter((r) => r.cancelled !== true);
  if (live.length === 0) return { ok: true, lines: [] };

  const docs = [...new Set(live.map((r) => r.doc_no))];
  const { data: heads, error: headErr } = await scopeToCompanyId(sb.from('mfg_sales_orders')
    .select('doc_no, status').in('doc_no', docs), args.companyId);
  if (headErr) return { ok: false, reason: `mfg_sales_orders: ${headErr.message}` };
  const liveDocs = new Set((heads as Array<{ doc_no: string; status: string | null }>)
    .filter((h) => !SO_LINK_DEAD_STATUSES.has(String(h.status ?? '').toUpperCase()))
    .map((h) => h.doc_no));

  const differing = live.filter((r) => liveDocs.has(r.doc_no) && !sameSpec(r, args.nextPo));
  const freezeByDoc = new Map<string, SoLineFreezeRead>();
  const lockByDoc = new Map<string, string | null>();
  const out: LinkedSoLineRead[] = [];
  for (const row of differing) {
    let blockedReason: string | null = null;
    if (String(row.item_code ?? '').trim() !== String(args.nextPo.item_code ?? '').trim()) {
      blockedReason = 'The product on the Sales Order line is different. Change it with a Sales Order amendment.';
    } else if (COMBO_KEYS.some((k) => asVariants(row.variants)?.[k] != null)) {
      blockedReason = 'This line is part of a sofa combo. Change it with a Sales Order amendment.';
    } else {
      if (!lockByDoc.has(row.doc_no)) lockByDoc.set(row.doc_no, await args.docLock(row.doc_no));
      const lock = lockByDoc.get(row.doc_no) ?? null;
      if (lock) {
        blockedReason = lock;
      } else {
        let freeze = freezeByDoc.get(row.doc_no);
        if (!freeze) { freeze = await readSoLineFreeze(sb, row.doc_no); freezeByDoc.set(row.doc_no, freeze); }
        if (!freeze.ok) {
          blockedReason = 'Could not check whether this line is delivered or invoiced, so it cannot be changed from here. Try again.';
        } else if (soLineWriteRefusal(freeze, [row.id])) {
          blockedReason = 'This line is already on a Delivery Order or Sales Invoice, so it cannot be changed.';
        }
      }
    }
    out.push({
      soItemId: row.id,
      soDocNo: row.doc_no,
      itemCode: String(row.item_code ?? ''),
      description: row.description,
      link: linkOf.get(row.id) ?? 'allocation',
      soSpec: specText(row),
      poSpec: specText(args.nextPo),
      canUpdate: blockedReason == null,
      blockedReason,
      row,
    });
  }
  return { ok: true, lines: out };
}

const publicSoLine = ({ row: _row, ...rest }: LinkedSoLineRead): LinkedSoLine => rest;

/** The PO line PATCH's decision gate: 409 body, or null to go ahead. */
export function linkedSoGate(
  lines: LinkedSoLineRead[],
  decision: LinkedSoDecision | null,
): { error: string; message: string; lines: LinkedSoLine[] } | null {
  if (lines.length === 0) return null;
  if (decision == null) {
    return {
      error: 'linked_so_variant_differs',
      message: 'This purchase order line is linked to Sales Order line(s) with a different specification. '
        + 'Choose whether to update the Sales Order too. If it is not updated, the received goods will not match the Sales Order.',
      lines: lines.map(publicSoLine),
    };
  }
  if (decision === 'update' && lines.some((l) => !l.canUpdate)) {
    return {
      error: 'linked_so_not_updatable',
      message: 'A linked Sales Order line cannot be changed from here, so nothing was saved. Keep the Sales Order as is, or change it with a Sales Order amendment.',
      lines: lines.map(publicSoLine),
    };
  }
  return null;
}

export type LinkedSoUpdateResult = {
  updated: Array<{ soDocNo: string; soItemId: string }>;
  failed: Array<{ soDocNo: string; soItemId: string; reason: string }>;
};

/** Write the PO line's spec onto each linked SO line, company-scoped, one
 *  UPDATE_LINE audit row per line (the SO line edit's own action). */
export async function updateLinkedSoLines(
  sb: Sb,
  args: {
    companyId: number;
    lines: LinkedSoLineRead[];
    poVariants: Record<string, unknown> | null;
    poNumber: string | null;
    actorId: string | null;
    actorName: string | null;
  },
): Promise<LinkedSoUpdateResult> {
  const result: LinkedSoUpdateResult = { updated: [], failed: [] };
  for (const line of args.lines) {
    const { row } = line;
    const variants = soVariantsFollowingPo(asVariants(row.variants), args.poVariants, row.item_group);
    const updates: Record<string, unknown> = {
      variants,
      description2: buildVariantSummary(String(row.item_group ?? ''), variants) || null,
    };
    const { error } = await scopeToCompanyId(
      sb.from('mfg_sales_order_items').update(updates).eq('id', row.id).eq('doc_no', row.doc_no),
      args.companyId,
    );
    if (error) {
      result.failed.push({ soDocNo: row.doc_no, soItemId: row.id, reason: error.message });
      continue;
    }
    const fieldChanges = soLineFieldChanges(row as unknown as Record<string, unknown>, updates);
    fieldChanges.unshift({ field: 'itemCode', to: row.item_code });
    await recordSoAudit(sb, {
      docNo: row.doc_no,
      action: 'UPDATE_LINE',
      actorId: args.actorId,
      actorName: args.actorName,
      fieldChanges,
      note: `Specification changed to match purchase order ${args.poNumber ?? '(unnumbered)'} when its line was edited.`,
    });
    result.updated.push({ soDocNo: row.doc_no, soItemId: row.id });
  }
  return result;
}

export type LinkedPoLine = {
  soItemId: string;
  itemCode: string;
  description: string | null;
  poId: string;
  poNumber: string;
  poItemId: string;
  link: 'direct' | 'allocation';
  receivedQty: number;
  grnNumbers: string[];
  willFollow: boolean;
};

type AmendmentLineIn = {
  salesOrderItemId?: string | null;
  changeType?: string;
  newItemCode?: string | null;
  newVariants?: unknown;
};

/** The SO line ids whose requested change moves the spec (item code or variant key). */
export async function amendmentSpecChangedLineIds(
  sb: Sb,
  companyId: number,
  docNo: string,
  lines: AmendmentLineIn[],
): Promise<{ ok: true; ids: string[] } | { ok: false; reason: string }> {
  const changes = lines.filter((l) => {
    const t = String(l.changeType ?? '').toUpperCase();
    return t !== 'ADD' && t !== 'REMOVE' && typeof l.salesOrderItemId === 'string' && l.salesOrderItemId !== ''
      && (l.newVariants !== undefined || (typeof l.newItemCode === 'string' && l.newItemCode.trim() !== ''));
  });
  if (changes.length === 0) return { ok: true, ids: [] };
  const { data, error } = await scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, item_code, item_group, variants')
    .eq('doc_no', docNo)
    .in('id', changes.map((l) => String(l.salesOrderItemId))), companyId);
  if (error) return { ok: false, reason: `mfg_sales_order_items: ${error.message}` };
  const stored = new Map((data as Array<SpecLine & { id: string }>).map((r) => [r.id, r]));
  const ids: string[] = [];
  for (const l of changes) {
    const cur = stored.get(String(l.salesOrderItemId));
    if (!cur) continue;
    const nextCode = typeof l.newItemCode === 'string' && l.newItemCode.trim() !== '' ? l.newItemCode.trim() : cur.item_code;
    const next: SpecLine = {
      item_code: nextCode,
      item_group: cur.item_group,
      variants: l.newVariants !== undefined ? asVariants(l.newVariants) : cur.variants,
    };
    if (!sameSpec(cur, next)) ids.push(cur.id);
  }
  return { ok: true, ids };
}

type PoItemRow = { id: string; purchase_order_id: string | null; so_item_id: string | null; received_qty: number | null };

/** Every live (not CANCELLED) PO line linked to these SO lines, by `so_item_id`
 *  or by an allocation slice, with what it has received and on which GRNs. */
export async function linkedPoLinesOfSoLines(
  sb: Sb,
  companyId: number,
  soItemIds: string[],
): Promise<{ ok: true; lines: LinkedPoLine[] } | { ok: false; reason: string }> {
  if (soItemIds.length === 0) return { ok: true, lines: [] };

  const direct = await chunkIn<PoItemRow>(soItemIds, (batch, from, to) => scopeToCompanyId(
    sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id, received_qty').in('so_item_id', batch), companyId,
  ).order('id', { ascending: true }).range(from, to));
  if (direct.error) return { ok: false, reason: `purchase_order_items: ${direct.error.message}` };

  const slices = await chunkIn<{ purchase_order_item_id: string; so_item_id: string | null }>(soItemIds, (batch, from, to) =>
    sb.from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id').in('so_item_id', batch)
      .order('purchase_order_item_id', { ascending: true }).range(from, to));
  if (slices.error) return { ok: false, reason: `purchase_order_item_allocations: ${slices.error.message}` };

  const pairs = new Map<string, { soItemId: string; poItemId: string; link: 'direct' | 'allocation' }>();
  for (const r of direct.data) {
    if (r.so_item_id) pairs.set(`${r.so_item_id}|${r.id}`, { soItemId: r.so_item_id, poItemId: r.id, link: 'direct' });
  }
  for (const s of slices.data) {
    const key = `${s.so_item_id ?? ''}|${s.purchase_order_item_id}`;
    if (s.so_item_id && !pairs.has(key)) pairs.set(key, { soItemId: s.so_item_id, poItemId: s.purchase_order_item_id, link: 'allocation' });
  }
  if (pairs.size === 0) return { ok: true, lines: [] };

  const poItemById = new Map(direct.data.map((r) => [r.id, r]));
  const missingItems = [...new Set([...pairs.values()].map((p) => p.poItemId))].filter((id) => !poItemById.has(id));
  if (missingItems.length > 0) {
    const more = await chunkIn<PoItemRow>(missingItems, (batch, from, to) => scopeToCompanyId(
      sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id, received_qty').in('id', batch), companyId,
    ).order('id', { ascending: true }).range(from, to));
    if (more.error) return { ok: false, reason: `purchase_order_items: ${more.error.message}` };
    for (const r of more.data) poItemById.set(r.id, r);
  }

  const poIds = [...new Set([...poItemById.values()].map((r) => r.purchase_order_id).filter((x): x is string => Boolean(x)))];
  const pos = await chunkIn<{ id: string; po_number: string | null; status: string | null }>(poIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_orders').select('id, po_number, status').in('id', batch), companyId)
      .order('id', { ascending: true }).range(from, to));
  if (pos.error) return { ok: false, reason: `purchase_orders: ${pos.error.message}` };
  const livePo = new Map(pos.data
    .filter((p) => String(p.status ?? '').toUpperCase() !== 'CANCELLED')
    .map((p) => [p.id, p]));

  const receivedItemIds = [...poItemById.values()].filter((r) => Number(r.received_qty ?? 0) > 0).map((r) => r.id);
  const grnsByItem = new Map<string, Set<string>>();
  if (receivedItemIds.length > 0) {
    const gl = await chunkIn<{ grn_id: string | null; purchase_order_item_id: string | null }>(receivedItemIds, (batch, from, to) =>
      sb.from('grn_items').select('grn_id, purchase_order_item_id').in('purchase_order_item_id', batch)
        .order('grn_id', { ascending: true }).range(from, to));
    if (gl.error) return { ok: false, reason: `grn_items: ${gl.error.message}` };
    const grnIds = [...new Set(gl.data.map((g) => g.grn_id).filter((x): x is string => Boolean(x)))];
    const grns = await chunkIn<{ id: string; grn_number: string | null; status: string | null }>(grnIds, (batch, from, to) =>
      sb.from('grns').select('id, grn_number, status').in('id', batch).order('id', { ascending: true }).range(from, to));
    if (grns.error) return { ok: false, reason: `grns: ${grns.error.message}` };
    const liveGrn = new Map(grns.data
      .filter((g) => String(g.status ?? '').toUpperCase() !== 'CANCELLED')
      .map((g) => [g.id, g.grn_number ?? g.id]));
    for (const g of gl.data) {
      const no = g.grn_id ? liveGrn.get(g.grn_id) : undefined;
      if (!no || !g.purchase_order_item_id) continue;
      const set = grnsByItem.get(g.purchase_order_item_id) ?? new Set<string>();
      set.add(no);
      grnsByItem.set(g.purchase_order_item_id, set);
    }
  }

  const { data: soRows, error: soErr } = await scopeToCompanyId(sb.from('mfg_sales_order_items')
    .select('id, item_code, description').in('id', [...new Set([...pairs.values()].map((p) => p.soItemId))]), companyId);
  if (soErr) return { ok: false, reason: `mfg_sales_order_items: ${soErr.message}` };
  const soById = new Map((soRows as Array<{ id: string; item_code: string | null; description: string | null }>).map((r) => [r.id, r]));

  const lines: LinkedPoLine[] = [];
  for (const p of pairs.values()) {
    const item = poItemById.get(p.poItemId);
    const po = item?.purchase_order_id ? livePo.get(item.purchase_order_id) : undefined;
    if (!item || !po) continue;
    const receivedQty = Number(item.received_qty ?? 0);
    const so = soById.get(p.soItemId);
    lines.push({
      soItemId: p.soItemId,
      itemCode: String(so?.item_code ?? ''),
      description: so?.description ?? null,
      poId: po.id,
      poNumber: po.po_number ?? po.id,
      poItemId: item.id,
      link: p.link,
      receivedQty,
      grnNumbers: [...(grnsByItem.get(item.id) ?? [])].sort(),
      willFollow: p.link === 'direct' && receivedQty <= 0,
    });
  }
  return { ok: true, lines };
}

/** The amendment submit's gate: 409 body until the requester has seen the
 *  linked PO lines, or null. `mismatch` = a line whose goods will not match. */
export function linkedPoGate(
  lines: LinkedPoLine[],
  confirmed: boolean,
): { error: string; mismatch: boolean; message: string; lines: LinkedPoLine[] } | null {
  if (lines.length === 0 || confirmed) return null;
  const mismatch = lines.some((l) => !l.willFollow);
  return {
    error: 'linked_po_lines_affected',
    mismatch,
    message: mismatch
      ? 'A changed line is already received on a purchase order, or is allocated from one that will not change. '
        + 'The goods on it are the old specification and will not match the Sales Order. Confirm to save anyway.'
      : 'The linked purchase order line(s) will also be changed to the new specification. Confirm to continue.',
    lines,
  };
}
