// ----------------------------------------------------------------------------
// delivery-row-mark — the Delivery Planning board's manual colour marks (owner
// 2026-09-26: 色板标记). The palette (tint + swatch) lives here so the look can
// change without a migration; the TOKENS must match the backend's
// scm/lib/row-mark-colours.ts, which is the write route's allow-list.
// ----------------------------------------------------------------------------

import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { serviceNotify } from './dialog-service';
import { writeFailed } from './mutation-error';

export type RowMarkColour = 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'grey';

/** One palette entry: the stored `token`, the operator-facing `label`, the soft
 *  row `tint`, and the solid `swatch` shown in the picker. The colours mirror the
 *  categories the HC Delivery sheet already uses (owner 2026-09-26): red = Fell
 *  Delivery, orange = Supplier Pickup, yellow = Lorry Service, green = SERVICE
 *  Delivery, cyan = Fair Setup/Dismantle, blue = SERVICE Inspection, purple =
 *  Transfer PG/SG + SERVICE Pickup, grey = No Outstation Delivery.
 *  A tint is its light hex behind a dark-only variable (theme.css), so a
 *  marked row stays readable in dark mode. */
export const ROW_MARK_PALETTE: { token: RowMarkColour; label: string; tint: string; swatch: string }[] = [
  { token: 'red',    label: 'Red',    tint: 'var(--hz-dk-mark-red, #fdeae8)', swatch: '#e34b3f' },
  { token: 'orange', label: 'Orange', tint: 'var(--hz-dk-mark-orange, #fdefda)', swatch: '#ef8a2b' },
  { token: 'yellow', label: 'Yellow', tint: 'var(--hz-dk-mark-yellow, #fcf7d3)', swatch: '#eccb2a' },
  { token: 'green',  label: 'Green',  tint: 'var(--hz-dk-mark-green, #e7f4ea)', swatch: '#3ea05a' },
  { token: 'cyan',   label: 'Cyan',   tint: 'var(--hz-dk-mark-cyan, #e1f3f5)', swatch: '#3bb3c0' },
  { token: 'blue',   label: 'Blue',   tint: 'var(--hz-dk-mark-blue, #e8effa)', swatch: '#5b8fd6' },
  { token: 'purple', label: 'Purple', tint: 'var(--hz-dk-mark-purple, #efeafa)', swatch: '#8f74c4' },
  { token: 'grey',   label: 'Grey',   tint: 'var(--hz-dk-mark-grey, #edeef0)', swatch: '#9aa0a8' },
];

const TINT = new Map(ROW_MARK_PALETTE.map((p) => [p.token, p.tint]));

/** The row background for a mark token, or undefined for no / unknown mark (so a
 *  stale token from a future palette never paints a row an unreadable colour). */
export function rowMarkTint(colour: string | null | undefined): string | undefined {
  return colour ? TINT.get(colour as RowMarkColour) : undefined;
}

type MarksResponse = { marks: { rowKey: string; colour: string }[] };

/** Every painted row, as a Map<rowKey, colour token>. Its own query key, so the
 *  board's frequent `['delivery-planning']` invalidations don't refetch it. */
export function useDeliveryRowMarks() {
  const q = useQuery({
    queryKey: ['delivery-row-marks'],
    queryFn: () =>
      authedFetch<MarksResponse>('/delivery-planning-row-marks').then(
        (r) => new Map(r.marks.map((m) => [m.rowKey, m.colour])),
      ),
    staleTime: 30_000,
  });
  useEffect(() => {
    if (q.error) {
      void serviceNotify({
        title: 'Row colours did not load',
        body: 'Coloured rows may be missing from this board. Reload the page to try again.',
        tone: 'error',
      });
    }
  }, [q.error]);
  return q;
}

export function useSetRowMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { rowKey: string; colour: RowMarkColour }) =>
      authedFetch<{ ok: true }>('/delivery-planning-row-marks', { method: 'PUT', body: JSON.stringify(v) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-row-marks'] }),
    onError: writeFailed,
  });
}

export function useClearRowMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rowKey: string) =>
      authedFetch<{ ok: true }>(`/delivery-planning-row-marks/${encodeURIComponent(rowKey)}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-row-marks'] }),
    onError: writeFailed,
  });
}

/* Paint / clear MANY rows at once from the bulk bar (owner 2026-09-26: 勾选几行
   → 点上方色块). Fans out to the single-row endpoints — a handful of selected
   rows, not a mass import — and reports any failure through the shared onError. */
export function useBulkSetRowMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ rowKeys, colour }: { rowKeys: string[]; colour: RowMarkColour }) =>
      Promise.all(rowKeys.map((rowKey) =>
        authedFetch<{ ok: true }>('/delivery-planning-row-marks', { method: 'PUT', body: JSON.stringify({ rowKey, colour }) }),
      )),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-row-marks'] }),
    onError: writeFailed,
  });
}

export function useBulkClearRowMark() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rowKeys: string[]) =>
      Promise.all(rowKeys.map((rowKey) =>
        authedFetch<{ ok: true }>(`/delivery-planning-row-marks/${encodeURIComponent(rowKey)}`, { method: 'DELETE' }),
      )),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['delivery-row-marks'] }),
    onError: writeFailed,
  });
}
