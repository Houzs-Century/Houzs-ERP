// MRP transfer suggestions on the page (owner 2026-12-03, both companies since 2026-12-17): what the
// operator has picked to move, what that covers, and what Proceed PO still
// orders (3A: units a transfer brings are taken out of the PO). Pure, so the
// table cells, the dialog and Proceed PO read one answer.

import type {
  ApproveTransfersBody, SkuTransferSuggestion, SofaTransferSuggestion, TransferSuggestions, TransferSource,
} from '../../vendor/scm/lib/mrp-transfer-queries';
import { coverShortLines } from '../../vendor/shared/mrp-transfer-cover';
import type { MrpSku } from '../../vendor/scm/lib/mrp-queries';
import { WH_NONE } from './mrp-model-pipeline';

/** What the operator changed: a Move qty per (suggestion, source), and the
 *  sofa sets switched off. Anything not touched keeps the server's pick. */
export type TransferPicks = { qty: Readonly<Partial<Record<string, number>>>; sofaOff: ReadonlySet<string> };

export const NO_PICKS: TransferPicks = { qty: {}, sofaOff: new Set() };

export const moveKey = (suggestionId: string, fromWarehouseId: string): string => `${suggestionId}||${fromWarehouseId}`;

/** The largest move a source allows for a row. */
export const maxMove = (s: SkuTransferSuggestion, src: TransferSource): number => Math.max(0, Math.min(src.free, s.shortage));

export function moveQtyOf(picks: TransferPicks, s: SkuTransferSuggestion, src: TransferSource): number {
  const v = picks.qty[moveKey(s.id, src.warehouseId)];
  return Math.max(0, Math.min(maxMove(s, src), Math.floor(v ?? src.suggestedQty)));
}

export const movedOf = (picks: TransferPicks, s: SkuTransferSuggestion): number =>
  Math.min(s.shortage, s.sources.reduce((n, src) => n + moveQtyOf(picks, s, src), 0));

export const sofaAccepted = (picks: TransferPicks, s: SofaTransferSuggestion): boolean =>
  s.ok && s.batchNo !== null && !picks.sofaOff.has(s.id);

export const skuRowKey = (warehouseId: string | null, itemCode: string, variantKey: string): string =>
  `sku|${warehouseId ?? WH_NONE}|${itemCode}|${variantKey}`;

/** The suggestion for a General-tab variant row, if any. */
export function suggestionForSku(data: TransferSuggestions | undefined, sku: Pick<MrpSku, 'warehouseId' | 'itemCode' | 'variantKey'>): SkuTransferSuggestion | undefined {
  if (!data?.enabled) return undefined;
  const k = skuRowKey(sku.warehouseId, sku.itemCode, sku.variantKey);
  return data.skus.find((s) => s.id === k);
}

/** The sofa sets of one Sofa-tab row (one SO at one warehouse). */
export function sofaSuggestionsFor(data: TransferSuggestions | undefined, warehouseId: string | null, soDocNo: string): SofaTransferSuggestion[] {
  if (!data?.enabled) return [];
  return data.sofaSets.filter((s) => s.toWarehouseId === warehouseId && s.soDocNo === soDocNo);
}

/** soItemId -> units of its shortage the picked moves cover. */
export function coverBySoItem(data: TransferSuggestions | undefined, picks: TransferPicks): Map<string, number> {
  const out = new Map<string, number>();
  if (!data?.enabled) return out;
  for (const s of data.skus) {
    for (const [id, n] of coverShortLines(s.lines, movedOf(picks, s))) out.set(id, (out.get(id) ?? 0) + n);
  }
  for (const s of data.sofaSets) {
    if (!sofaAccepted(picks, s)) continue;
    for (const m of s.modules) out.set(m.soItemId, (out.get(m.soItemId) ?? 0) + m.shortageQty);
  }
  return out;
}

/** What a dialog line edits: a SKU move (qty through `moveKey`) or a whole sofa set. */
export type RoutePick =
  | { kind: 'sku'; suggestionId: string; fromWarehouseId: string; max: number; suggested: number }
  | { kind: 'sofa'; suggestionId: string };

export type RouteLine = {
  pickKey: string;
  pick: RoutePick;
  itemCode: string;
  label: string | null;
  qty: number;
  soDocNos: string[];
  taken: string;
  batchNo: string | null;
  checkCondition: boolean;
};

export type TransferRoute = {
  fromWarehouseId: string;
  fromLabel: string;
  toWarehouseId: string;
  toLabel: string;
  lines: RouteLine[];
  units: number;
};

/** How a source's move splits by status, dead first (the server picks lots
 *  the same way): "Dead 9 · Buffer 2". */
export function takenLabel(src: TransferSource, qty: number): string {
  const dead = Math.min(src.dead, qty);
  const buffer = Math.min(src.buffer, qty - dead);
  const rest = qty - dead - buffer;
  return [dead ? `Dead ${dead}` : '', buffer ? `Buffer ${buffer}` : '', rest ? `Free ${rest}` : ''].filter(Boolean).join(' · ');
}

const label = (code: string | null, name: string | null): string => code ?? name ?? '—';

/** The picked moves, one group per route (from -> to), as the dialog shows
 *  them and as the server will create them. */
export function routesOf(data: TransferSuggestions | undefined, picks: TransferPicks): TransferRoute[] {
  const by = new Map<string, TransferRoute>();
  const route = (fromId: string, fromLabel: string, toId: string, toLabel: string): TransferRoute => {
    const k = `${fromId}|${toId}`;
    const r = by.get(k) ?? { fromWarehouseId: fromId, fromLabel, toWarehouseId: toId, toLabel, lines: [], units: 0 };
    by.set(k, r);
    return r;
  };
  if (!data?.enabled) return [];
  for (const s of data.skus) {
    let left = movedOf(picks, s);
    const cover = coverShortLines(s.lines, left);
    const docs = s.lines.filter((l) => cover.has(l.soItemId)).map((l) => l.soDocNo);
    for (const src of s.sources) {
      const qty = Math.min(left, moveQtyOf(picks, s, src));
      if (qty <= 0) continue;
      left -= qty;
      const r = route(src.warehouseId, label(src.warehouseCode, src.warehouseName), s.toWarehouseId, label(s.toWarehouseCode, s.toWarehouseName));
      r.lines.push({ pickKey: moveKey(s.id, src.warehouseId), pick: { kind: 'sku', suggestionId: s.id, fromWarehouseId: src.warehouseId, max: maxMove(s, src), suggested: src.suggestedQty }, itemCode: s.itemCode, label: s.variantLabel, qty, soDocNos: docs, taken: takenLabel(src, qty), batchNo: null, checkCondition: src.kind === 'display' });
      r.units += qty;
    }
  }
  for (const s of data.sofaSets) {
    if (!sofaAccepted(picks, s)) continue;
    for (const m of s.modules) {
      for (const mv of m.moves) {
        const r = route(mv.fromWarehouseId, label(mv.fromWarehouseCode, null), s.toWarehouseId, label(s.toWarehouseCode, s.toWarehouseName));
        r.lines.push({ pickKey: `sofa||${s.id}`, pick: { kind: 'sofa', suggestionId: s.id }, itemCode: m.itemCode, label: s.variantLabel, qty: mv.qty, soDocNos: [s.soDocNo], taken: `Batch ${s.batchNo ?? ''}`, batchNo: s.batchNo, checkCondition: mv.fromKind === 'display' });
        r.units += mv.qty;
      }
    }
  }
  return [...by.values()].sort((a, b) => a.fromLabel.localeCompare(b.fromLabel) || a.toLabel.localeCompare(b.toLabel));
}

export function approveBody(data: TransferSuggestions | undefined, picks: TransferPicks, notes: string, transferDate: string): ApproveTransfersBody {
  const moves: ApproveTransfersBody['moves'] = [];
  const sofaSets: ApproveTransfersBody['sofaSets'] = [];
  if (data?.enabled) {
    for (const s of data.skus) {
      let left = movedOf(picks, s);
      for (const src of s.sources) {
        const qty = Math.min(left, moveQtyOf(picks, s, src));
        if (qty <= 0) continue;
        left -= qty;
        moves.push({ suggestionId: s.id, fromWarehouseId: src.warehouseId, qty });
      }
    }
    for (const s of data.sofaSets) if (sofaAccepted(picks, s) && s.batchNo) sofaSets.push({ suggestionId: s.id, batchNo: s.batchNo });
  }
  return { moves, sofaSets, notes: notes.trim() || null, transferDate: transferDate || null };
}

/** The Transfer cell's two lines: where from, and what it does to the PO. */
export function skuCell(s: SkuTransferSuggestion, picks: TransferPicks): { from: string[]; verdict: string; covers: 'all' | 'partial' | 'none' } {
  const moved = movedOf(picks, s);
  const from = s.sources
    .map((src) => ({ src, qty: moveQtyOf(picks, s, src) }))
    .filter((x) => x.qty > 0)
    .map((x) => `${x.qty} from ${label(x.src.warehouseCode, x.src.warehouseName)}${x.src.kind === 'display' ? ' (display)' : ''}`);
  if (moved <= 0) return { from: [], verdict: s.sources.some((x) => x.free > 0) ? 'Not picked · order all' : 'None free elsewhere', covers: 'none' };
  if (moved >= s.shortage) return { from, verdict: 'Covers all · no PO', covers: 'all' };
  return { from, verdict: `Partial · order ${s.shortage - moved}`, covers: 'partial' };
}

export function sofaCell(s: SofaTransferSuggestion, picks: TransferPicks): { from: string[]; verdict: string; covers: 'all' | 'none' } {
  if (!s.ok) return { from: [], verdict: s.reason ?? 'No single batch elsewhere', covers: 'none' };
  const whs = [...new Set(s.modules.flatMap((m) => m.moves.map((mv) => mv.fromWarehouseCode ?? '—')))];
  if (!sofaAccepted(picks, s)) return { from: [], verdict: 'Not picked · order all', covers: 'none' };
  return { from: [`Set from ${whs.join(', ')}`, `Batch ${s.batchNo ?? ''}`], verdict: 'Covers all · no PO', covers: 'all' };
}

/** The summary strip and the toolbar button. */
export function transferSummary(data: TransferSuggestions | undefined, picks: TransferPicks): { rows: number; short: number; moved: number; transfers: number } {
  if (!data?.enabled) return { rows: 0, short: 0, moved: 0, transfers: 0 };
  let rows = 0; let short = 0; let moved = 0;
  for (const s of data.skus) {
    const m = movedOf(picks, s);
    short += s.shortage;
    if (m > 0) { rows += 1; moved += m; }
  }
  for (const s of data.sofaSets) {
    short += s.shortage;
    if (sofaAccepted(picks, s)) { rows += 1; moved += s.shortage; }
  }
  return { rows, short, moved, transfers: routesOf(data, picks).length };
}

/** Only what a warehouse can give (owner 2026-12-07: "default warehouse only,
 *  click to show all"). Display / showroom sources drop out; a SKU with no
 *  warehouse source left, and a sofa set that needs any non-warehouse move,
 *  are not suggested. */
export function warehouseOnlyTransfers(data: TransferSuggestions | undefined): TransferSuggestions | undefined {
  if (!data?.enabled) return data;
  return {
    ...data,
    skus: data.skus.map((s) => ({ ...s, sources: s.sources.filter((src) => src.kind === 'warehouse') })).filter((s) => s.sources.length > 0),
    sofaSets: data.sofaSets.filter((s) => s.modules.every((m) => m.moves.every((mv) => mv.fromKind === 'warehouse'))),
  };
}

/** The most a dialog line may move: what was suggested (or picked when the
 *  dialog opened), never more than the source spares. */
export const qtyCap = (l: RouteLine): number =>
  l.pick.kind === 'sku' ? Math.max(1, Math.min(l.pick.max, Math.max(l.pick.suggested, l.qty))) : l.qty;

/** A typed Qty kept within 1..cap. */
export const clampQty = (typed: string, cap: number): number =>
  Math.max(1, Math.min(cap, Math.floor(Number(typed) || 1)));

/** pickKey -> units the picks move on that line now (a sofa set: every module). */
export function pickedQtyByKey(routes: readonly TransferRoute[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of routes) for (const l of r.lines) out.set(l.pickKey, (out.get(l.pickKey) ?? 0) + l.qty);
  return out;
}

/** The advice chip of a table row: what the picks move, or what could move. */
export type TransferAdvice = { suggestionId: string; text: string; picked: boolean };

const sourceNote = (src: TransferSource, qty: number): string =>
  `${takenLabel(src, qty)}${src.kind === 'display' ? ', display' : ''}`;

export function skuAdvice(s: SkuTransferSuggestion, picks: TransferPicks): TransferAdvice | null {
  const picked = s.sources.map((src) => ({ src, qty: moveQtyOf(picks, s, src) })).filter((x) => x.qty > 0);
  if (picked.length > 0) {
    return {
      suggestionId: s.id,
      picked: true,
      text: picked.map((x) => `Transfer ${x.qty} from ${label(x.src.warehouseCode, x.src.warehouseName)} (${sourceNote(x.src, x.qty)})`).join('; '),
    };
  }
  const free = s.sources.filter((src) => maxMove(s, src) > 0);
  if (free.length === 0) return null;
  return {
    suggestionId: s.id,
    picked: false,
    text: `Transfer possible: ${free.map((src) => `${maxMove(s, src)} at ${label(src.warehouseCode, src.warehouseName)}`).join(', ')}`,
  };
}

/** Warehouse-only view (the default) hides display stock; say it is there. */
export function hiddenDisplayAdvice(s: SkuTransferSuggestion): TransferAdvice | null {
  const shown = s.sources.filter((src) => src.kind === 'display' && maxMove(s, src) > 0);
  if (shown.length === 0) return null;
  return {
    suggestionId: s.id,
    picked: false,
    text: `Display stock: ${shown.map((src) => `${maxMove(s, src)} at ${label(src.warehouseCode, src.warehouseName)}`).join(', ')} (All locations)`,
  };
}

const sofaFrom = (s: SofaTransferSuggestion): string =>
  [...new Set(s.modules.flatMap((m) => m.moves.map((mv) => mv.fromWarehouseCode ?? '—')))].join(', ');

export function sofaAdvice(s: SofaTransferSuggestion, picks: TransferPicks): TransferAdvice | null {
  if (!s.ok || s.batchNo === null) return null;
  const on = sofaAccepted(picks, s);
  return { suggestionId: s.id, picked: on, text: `${on ? '' : 'Transfer possible: '}Set from ${sofaFrom(s)}, Batch ${s.batchNo}` };
}

/** soItemId -> the chip of an SO line the picked moves cover. */
export function lineAdviceBySoItem(data: TransferSuggestions | undefined, picks: TransferPicks): Map<string, TransferAdvice> {
  const out = new Map<string, TransferAdvice>();
  if (!data?.enabled) return out;
  for (const s of data.skus) {
    const from = s.sources.filter((src) => moveQtyOf(picks, s, src) > 0).map((src) => label(src.warehouseCode, src.warehouseName));
    for (const [id, n] of coverShortLines(s.lines, movedOf(picks, s))) {
      if (n > 0) out.set(id, { suggestionId: s.id, picked: true, text: `Transfer ${n} from ${from.join(', ')}` });
    }
  }
  for (const s of data.sofaSets) {
    const a = sofaAdvice(s, picks);
    if (!a?.picked) continue;
    for (const m of s.modules) out.set(m.soItemId, a);
  }
  return out;
}

/** Ticking a source in the panel: the server's pick, else what the row still lacks, capped by what the source can spare. */
export function tickQtyOf(picks: TransferPicks, s: SkuTransferSuggestion, src: TransferSource): number {
  const max = maxMove(s, src);
  if (src.suggestedQty > 0) return Math.min(max, src.suggestedQty);
  return Math.min(max, Math.max(1, s.shortage - movedOf(picks, s)));
}

/** "Order a PO instead": every source of the row unticked, so its whole shortage goes to Proceed PO. */
export function withoutRowPicks(picks: TransferPicks, s: SkuTransferSuggestion): TransferPicks {
  const qty = { ...picks.qty };
  for (const src of s.sources) qty[moveKey(s.id, src.warehouseId)] = 0;
  return { ...picks, qty };
}

const unitsText = (n: number): string => `${n} ${n === 1 ? 'unit' : 'units'}`;

/** The one-sentence result under a row's transfer panel. */
export function transferResultText(s: SkuTransferSuggestion, picks: TransferPicks): string {
  const moved = movedOf(picks, s);
  if (moved === 0) return `Nothing picked. ${unitsText(s.shortage)} go to Proceed PO.`;
  const from = s.sources.filter((src) => moveQtyOf(picks, s, src) > 0)
    .map((src) => `${moveQtyOf(picks, s, src)} from ${src.warehouseCode ?? src.warehouseName ?? '-'}`).join(' and ');
  const covered = coverShortLines(s.lines, moved);
  const sos = [...new Set(s.lines.filter((l) => (covered.get(l.soItemId) ?? 0) > 0).map((l) => l.soDocNo))].join(', ');
  const rest = s.shortage - moved;
  return rest <= 0
    ? `${sos} covered by ${from}. No PO needed.`
    : `${sos} covered by ${from}. ${unitsText(rest)} still go to Proceed PO.`;
}
