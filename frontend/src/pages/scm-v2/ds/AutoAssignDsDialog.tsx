import { useMemo, useState } from 'react';
import { Button } from '@2990s/design-system';
import { CenteredModal } from '../../../vendor/scm/components/Modal';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import { variantKeyLabel } from '../../../vendor/scm/lib/variant-key-label';
import { compactVariant } from '../../../vendor/scm/lib/ds-variant-rows';
import { fmtCount, fmtSen, pieceNumberLabel, type DeadPiece } from '../../../vendor/scm/lib/dead-stock-queries';

const PER_PIECE = new Set(['SOFA', 'BEDFRAME', 'MATTRESS', 'DINING']);

/** PURE. The sofa-set key a piece joins on Auto assign, or null for a loose piece. */
export const assignSetKey = (p: Pick<DeadPiece, 'category' | 'batchNo' | 'itemCode'>): string | null =>
  ((p.category ?? '').toUpperCase() === 'SOFA' && p.batchNo ? `${p.batchNo}|${p.itemCode.split('-')[0] || p.itemCode}` : null);

export type AssignPlan = {
  warehouses: Array<{ warehouseId: string; warehouseCode: string; pieces: DeadPiece[]; pcs: number; numbers: number }>;
  pcs: number; sets: number; numbers: number; valueSen: number;
};

/** PURE. What Auto assign will do: pieces, sofa sets and DS numbers per warehouse (owner 2026-12-16: one DS per sofa set, one per bulk line). */
export function planAssign(pieces: readonly DeadPiece[]): AssignPlan {
  const byWh = new Map<string, DeadPiece[]>();
  for (const p of pieces) byWh.set(p.warehouseId, [...(byWh.get(p.warehouseId) ?? []), p]);
  let sets = 0;
  const warehouses = [...byWh].map(([warehouseId, ps]) => {
    const size = new Map<string, number>();
    const perCode = new Map<string, Map<string, number>>();
    for (const p of ps) {
      const k = assignSetKey(p);
      if (!k) continue;
      size.set(k, (size.get(k) ?? 0) + 1);
      const codes = perCode.get(k) ?? new Map<string, number>();
      codes.set(p.itemCode, (codes.get(p.itemCode) ?? 0) + p.qty);
      perCode.set(k, codes);
    }
    const setKeys = [...size].filter(([, n]) => n > 1).map(([k]) => k);
    const setCount = setKeys.reduce((n, k) => n + Math.max(...(perCode.get(k)?.values() ?? [1])), 0);
    sets += setCount;
    const loose = ps.filter((p) => { const k = assignSetKey(p); return !k || (size.get(k) ?? 0) < 2; });
    const numbers = setCount + loose.reduce((n, p) => n + (PER_PIECE.has((p.category ?? '').toUpperCase()) ? p.qty : 1), 0);
    return { warehouseId, warehouseCode: ps[0]?.warehouseCode ?? '', pieces: ps, pcs: ps.reduce((n, p) => n + p.qty, 0), numbers };
  }).sort((a, b) => a.warehouseCode.localeCompare(b.warehouseCode));
  return {
    warehouses, sets,
    pcs: warehouses.reduce((n, w) => n + w.pcs, 0),
    numbers: warehouses.reduce((n, w) => n + w.numbers, 0),
    valueSen: pieces.reduce((n, p) => n + (p.unitCostSen ?? 0) * p.qty, 0),
  };
}

/** The Auto assign DS number dialog: scope summary, one group per warehouse, a sticky confirm footer. */
export function AutoAssignDsDialog({ pieces, skippedNoCost, scopeLabel, racks, onRack, assigning, onConfirm, onClose }: {
  pieces: DeadPiece[];
  skippedNoCost: number;
  scopeLabel: string;
  racks: Record<string, string | null>;
  onRack: (key: string, rackId: string | null) => void;
  assigning: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const plan = useMemo(() => planAssign(pieces), [pieces]);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setClosed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <CenteredModal title="Auto assign DS number" onClose={onClose} width="min(900px, 100%)">
      <div className="rounded-lg border border-border bg-surface-2 px-3.5 py-2.5 text-[13px]">
        <div className="font-semibold text-ink">
          {scopeLabel} · {plan.sets ? `${fmtCount(plan.sets)} sets / ` : ''}{fmtCount(plan.pcs)} pcs · {fmtSen(plan.valueSen)}
        </div>
        <div className="text-[12px] text-ink-muted">
          {fmtCount(plan.numbers)} DS numbers: one per piece, one per sofa set (1/n on each sticker), one per line for bulk items. Saved as a stock transfer in the same warehouse, so the history and the old batch are kept.
        </div>
        {skippedNoCost > 0 && (
          <div className="mt-1 text-[12px] font-semibold text-warning-text">{fmtCount(skippedNoCost)} lines with no cost are left out. Set a value on them first.</div>
        )}
      </div>
      <div className="mt-3 flex flex-col gap-2">
        {plan.warehouses.map((w) => {
          const open = !closed.has(w.warehouseId);
          return (
            <section key={w.warehouseId} className="overflow-hidden rounded-lg border border-border">
              <button type="button" onClick={() => toggle(w.warehouseId)} aria-expanded={open}
                className="flex w-full items-center justify-between bg-surface-2 px-3 py-2 text-left text-[12.5px] font-semibold text-ink">
                <span>{open ? '▾' : '▸'} {w.warehouseCode}</span>
                <span className="font-mono text-[11.5px] text-ink-muted">{fmtCount(w.pcs)} pcs · {fmtCount(w.numbers)} DS</span>
              </button>
              {open && (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12.5px]">
                    <thead>
                      <tr className="text-left font-mono text-[10px] uppercase tracking-brand text-ink-muted">
                        <th className="px-3 py-1.5">Item / variant</th>
                        <th className="px-3 py-1.5">Batch now</th>
                        <th className="px-3 py-1.5 text-right">Pcs</th>
                        <th className="px-3 py-1.5">Set</th>
                        <th className="min-w-[160px] px-3 py-1.5">Rack</th>
                      </tr>
                    </thead>
                    <tbody>
                      {w.pieces.map((p) => {
                        const set = assignSetKey(p);
                        return (
                          <tr key={p.key} className="border-t border-border align-middle">
                            <td className="max-w-[320px] px-3 py-1.5">
                              <span className="block truncate font-mono">{p.itemCode}</span>
                              <span className="block truncate text-[11px] text-ink-muted" title={variantKeyLabel(p.variantKey, '')}>{compactVariant(p.variantKey) || 'no variant'}</span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-mono">{pieceNumberLabel(p)}</td>
                            <td className="px-3 py-1.5 text-right font-mono">{fmtCount(p.qty)}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 text-ink-muted">{set && w.pieces.filter((q) => assignSetKey(q) === set).length > 1 ? set.split('|')[0] : '-'}</td>
                            <td className="px-3 py-1.5">
                              <LineRackSelect warehouseId={p.warehouseId} value={racks[p.key] ?? null} onChange={(id) => onRack(p.key, id)} ariaLabel={`Rack for ${p.itemCode}`} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
      </div>
      <div className="sticky bottom-0 -mx-1 mt-3 flex items-center justify-end gap-2 border-t border-border bg-surface px-1 pt-3">
        <Button variant="ghost" size="md" onClick={onClose}>Cancel</Button>
        <Button variant="primary" size="md" disabled={assigning || !plan.numbers} onClick={onConfirm}>
          {assigning ? 'Assigning...' : `Give ${fmtCount(plan.numbers)} DS numbers and print`}
        </Button>
      </div>
    </CenteredModal>
  );
}
