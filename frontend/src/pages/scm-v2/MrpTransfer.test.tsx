import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import type { SkuTransferSuggestion, SofaTransferSuggestion, TransferSuggestions } from '../../vendor/scm/lib/mrp-transfer-queries';
import {
  NO_PICKS, approveBody, coverBySoItem, hiddenDisplayAdvice, lineAdviceBySoItem, moveKey, routesOf, skuAdvice, skuCell, sofaAdvice, sofaCell, suggestionForSku, transferResultText, transferSummary, warehouseOnlyTransfers, withoutRowPicks,
  type TransferPicks,
} from './mrp-transfer';
import { SkuTransferPanel, TransferCell } from './MrpTransferPanel';
import { MrpTransferDialog } from './MrpTransferDialog';

const authedFetch = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => authedFetch(...a) }));

const bolster: SkuTransferSuggestion = {
  id: 'sku|SRW|AK-BOLSTER|', kind: 'sku', toWarehouseId: 'SRW', toWarehouseCode: 'SRW WAREHOUSE', toWarehouseName: 'SARAWAK WAREHOUSE',
  itemCode: 'AK-BOLSTER', variantKey: '', description: 'AKEMI SOFT BOLSTER', variantLabel: null, shortage: 9, suggestedQty: 9,
  lines: [
    { soItemId: 'a', soDocNo: 'HC-SO-011905', deliveryDate: '2027-01-12', shortageQty: 1 },
    { soItemId: 'b', soDocNo: 'HC-SO-007857', deliveryDate: '2027-01-15', shortageQty: 8 },
  ],
  sources: [
    { warehouseId: 'KL', warehouseCode: 'KL WAREHOUSE', warehouseName: 'BALAKONG WAREHOUSE', kind: 'warehouse', onHand: 31, neededThere: 18, free: 13, dead: 9, buffer: 4, suggestedQty: 9, heldFor: [],
      stock: [
        { label: 'HC-PO-2611-004', poNumber: 'HC-PO-2611-004', batchNo: 'HC-PO-2611-004', sourceDocType: 'GRN', sourceDocNo: 'HC-GRN-1', racks: ['A-03'], rackGuess: false, onHand: 20, free: 13, heldFor: ['HC-SO-000111'] },
        { label: 'No PO (AutoCount opening)', poNumber: null, batchNo: null, sourceDocType: 'AC_CUTOVER', sourceDocNo: 'AC-BAL-1', racks: ['B-07'], rackGuess: true, onHand: 11, free: 0, heldFor: [] },
      ] },
    { warehouseId: 'KLD', warehouseCode: 'KL DISPLAY', warehouseName: 'BALAKONG DISPLAY', kind: 'display', onHand: 5, neededThere: 0, free: 5, dead: 5, buffer: 0, suggestedQty: 0, heldFor: [], stock: [] },
  ],
};
const sofa: SofaTransferSuggestion = {
  id: 'sofa|SRW|HC-SO-9|CODY', kind: 'sofa', toWarehouseId: 'SRW', toWarehouseCode: 'SRW WAREHOUSE', toWarehouseName: null,
  soDocNo: 'HC-SO-9', description: 'Cody', variantLabel: 'Modenza 01', anchorBatch: null, shortage: 2, ok: true, reason: null, batchNo: 'HC-PO-1',
  modules: [
    { soItemId: 'm1', itemCode: 'CODY-1A', variantKey: 'v', shortageQty: 1, moves: [{ fromWarehouseId: 'PG', fromWarehouseCode: 'PG WAREHOUSE', fromKind: 'warehouse', qty: 1 }] },
    { soItemId: 'm2', itemCode: 'CODY-2S', variantKey: 'v', shortageQty: 1, moves: [{ fromWarehouseId: 'PG', fromWarehouseCode: 'PG WAREHOUSE', fromKind: 'warehouse', qty: 1 }] },
  ],
};
const data: TransferSuggestions = { enabled: true, skus: [bolster], sofaSets: [sofa] };

describe('picked moves and what Proceed PO still orders', () => {
  test('the server pick covers the row and its lines leave Proceed PO', () => {
    expect(skuCell(bolster, NO_PICKS)).toEqual({ from: ['9 from KL WAREHOUSE'], verdict: 'Covers all · no PO', covers: 'all' });
    expect([...coverBySoItem(data, NO_PICKS)]).toEqual([['a', 1], ['b', 8], ['m1', 1], ['m2', 1]]);
  });
  test('a smaller move leaves the rest to order, earliest delivery covered first', () => {
    const picks = { qty: { [moveKey(bolster.id, 'KL')]: 3 }, sofaOff: new Set<string>() };
    expect(skuCell(bolster, picks).verdict).toBe('Partial · order 6');
    expect(coverBySoItem(data, picks).get('a')).toBe(1);
    expect(coverBySoItem(data, picks).get('b')).toBe(2);
  });
  test('a move never exceeds what the source can spare or the row needs', () => {
    const picks = { qty: { [moveKey(bolster.id, 'KL')]: 50 }, sofaOff: new Set<string>() };
    expect(approveBody(data, picks, '', '').moves).toEqual([{ suggestionId: bolster.id, fromWarehouseId: 'KL', qty: 9 }]);
  });
  test('a sofa set switched off is ordered whole', () => {
    const picks = { qty: {}, sofaOff: new Set([sofa.id]) };
    expect(sofaCell(sofa, picks).covers).toBe('none');
    expect(coverBySoItem(data, picks).has('m1')).toBe(false);
  });
  test('2990: the server says disabled, so nothing is covered and nothing is suggested', () => {
    const off: TransferSuggestions = { enabled: false, skus: [], sofaSets: [] };
    expect(coverBySoItem(off, NO_PICKS).size).toBe(0);
    expect(suggestionForSku(off, { warehouseId: 'SRW', itemCode: 'AK-BOLSTER', variantKey: '' })).toBeUndefined();
    expect(transferSummary(off, NO_PICKS)).toEqual({ rows: 0, short: 0, moved: 0, transfers: 0 });
  });
  test('routes group the moves from -> to', () => {
    const routes = routesOf(data, NO_PICKS);
    expect(routes.map((r) => [r.fromLabel, r.toLabel, r.units])).toEqual([['KL WAREHOUSE', 'SRW WAREHOUSE', 9], ['PG WAREHOUSE', 'SRW WAREHOUSE', 2]]);
    expect(routes[0]!.lines[0]).toMatchObject({ taken: 'Dead 9', soDocNos: ['HC-SO-011905', 'HC-SO-007857'] });
    expect(approveBody(data, NO_PICKS, ' MRP shortage SRW ', '2026-12-03')).toEqual({
      moves: [{ suggestionId: bolster.id, fromWarehouseId: 'KL', qty: 9 }],
      sofaSets: [{ suggestionId: sofa.id, batchNo: 'HC-PO-1' }],
      notes: 'MRP shortage SRW', transferDate: '2026-12-03',
    });
  });
});

const renderPanel = (s: SkuTransferSuggestion, onMove: (id: string, from: string, qty: number) => void, extra: { picks?: TransferPicks; onKeep?: () => void; onOrderPo?: (s: SkuTransferSuggestion) => void } = {}) =>
  render(<MemoryRouter><SkuTransferPanel s={s} picks={extra.picks ?? NO_PICKS} today="2026-12-10" onMove={onMove} onKeep={extra.onKeep ?? vi.fn()} onOrderPo={extra.onOrderPo ?? vi.fn()} /></MemoryRouter>);

describe('the Transfer column and the sources panel', () => {
  test('the cell names the source and what it does to the PO', () => {
    render(<TransferCell skus={[bolster]} sofa={[]} picks={NO_PICKS} />);
    expect(screen.getByText('9 from KL WAREHOUSE')).toBeTruthy();
    expect(screen.getByText('Covers all · no PO')).toBeTruthy();
  });
  test('the panel lists every source with an editable Move qty and labels display stock', () => {
    const onMove = vi.fn();
    renderPanel(bolster, onMove);
    expect(screen.getByText('Dead 9')).toBeTruthy();
    expect(screen.getByText('Buffer 4')).toBeTruthy();
    expect(screen.getByText(/check condition/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Move from KL WAREHOUSE'), { target: { value: '20' } });
    expect(onMove).toHaveBeenCalledWith(bolster.id, 'KL', 9);
  });
  test('each source says which stock it is: PO or no-PO source, rack, units, the order it is held for', () => {
    renderPanel(bolster, vi.fn());
    expect(screen.getByText('13 free of 31 on hand, 18 needed there')).toBeTruthy();
    const rows = screen.getAllByTestId('transfer-stock-row').map((r) => r.textContent);
    expect(rows).toEqual([
      'HC-PO-2611-004· rack A-03· 20 units (13 free)· held for HC-SO-000111',
      'No PO (AutoCount opening)· rack B-07 (likely)· 11 units (0 free)',
    ]);
  });
  test('stock that came through a transfer is named by its origin, with the transfer after it', () => {
    const src = { ...bolster.sources[0]!, stock: [{ ...bolster.sources[0]!.stock[0]!, via: ['HC-ST-2612-004'] }] };
    renderPanel({ ...bolster, sources: [src] }, vi.fn());
    expect(screen.getAllByTestId('transfer-stock-row')[0]?.textContent).toBe('HC-PO-2611-004(via HC-ST-2612-004)· rack A-03· 20 units (13 free)· held for HC-SO-000111');
  });
  test('a location with nothing free is not listed; with none free anywhere the panel says a PO is needed', () => {
    const kl = { ...bolster.sources[0]!, onHand: 1, neededThere: 1, free: 0, dead: 0, buffer: 0, suggestedQty: 0, heldFor: ['HC-SO-009000'], stock: [] };
    const none: SkuTransferSuggestion = { ...bolster, suggestedQty: 0, sources: [kl] };
    renderPanel(none, vi.fn());
    expect(screen.getByText('No free stock at other locations - this needs a PO.')).toBeTruthy();
    expect(screen.getByText('KL WAREHOUSE has 1, held for HC-SO-009000.')).toBeTruthy();
    expect(screen.queryByLabelText('Move from KL WAREHOUSE')).toBeNull();
    expect(skuCell(none, NO_PICKS)).toEqual({ from: [], verdict: 'None free elsewhere', covers: 'none' });
    expect(transferSummary({ enabled: true, skus: [none], sofaSets: [] }, NO_PICKS)).toMatchObject({ rows: 0, moved: 0, transfers: 0 });
  });
});

describe('the transfer panel: who is waiting -> can come from -> result', () => {
  test('who is waiting lists each order with its qty, delivery date and days to go', () => {
    renderPanel(bolster, vi.fn());
    const cards = screen.getAllByTestId('transfer-waiting').map((c) => c.textContent);
    expect(cards[0]).toContain('HC-SO-011905');
    expect(cards[0]).toContain('1 unit');
    expect(cards[0]).toContain('from SRW WAREHOUSE');
    expect(cards[0]).toContain('33 days to delivery');
    expect(screen.getByRole('link', { name: 'HC-SO-007857' }).getAttribute('href')).toBe('/scm/sales-orders/HC-SO-007857');
  });
  test('the server pick is ticked with its Move qty; an unpicked source says Not picked', () => {
    renderPanel(bolster, vi.fn());
    expect((screen.getByLabelText('Take from KL WAREHOUSE') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Move from KL WAREHOUSE') as HTMLInputElement).value).toBe('9');
    expect((screen.getByLabelText('Take from KL DISPLAY') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByLabelText('Move from KL DISPLAY')).toBeNull();
    expect(screen.getByText('Not picked')).toBeTruthy();
  });
  test('ticking a source moves what the row still lacks; unticking moves nothing', () => {
    const onMove = vi.fn();
    const picks: TransferPicks = { qty: { [moveKey(bolster.id, 'KL')]: 4 }, sofaOff: new Set() };
    renderPanel(bolster, onMove, { picks });
    fireEvent.click(screen.getByLabelText('Take from KL DISPLAY'));
    expect(onMove).toHaveBeenLastCalledWith(bolster.id, 'KLD', 5);
    fireEvent.click(screen.getByLabelText('Take from KL WAREHOUSE'));
    expect(onMove).toHaveBeenLastCalledWith(bolster.id, 'KL', 0);
  });
  test('the result says in one sentence what will happen', () => {
    expect(transferResultText(bolster, NO_PICKS)).toBe('HC-SO-011905, HC-SO-007857 covered by 9 from KL WAREHOUSE. No PO needed.');
    const part: TransferPicks = { qty: { [moveKey(bolster.id, 'KL')]: 3 }, sofaOff: new Set() };
    expect(transferResultText(bolster, part)).toBe('HC-SO-011905, HC-SO-007857 covered by 3 from KL WAREHOUSE. 6 units still go to Proceed PO.');
    expect(transferResultText(bolster, withoutRowPicks(NO_PICKS, bolster))).toBe('Nothing picked. 9 units go to Proceed PO.');
    renderPanel(bolster, vi.fn());
    expect(screen.getByTestId('transfer-result').textContent).toBe('Result: HC-SO-011905, HC-SO-007857 covered by 9 from KL WAREHOUSE. No PO needed.');
  });
  test('Keep this transfer opens the approve dialog; Order a PO instead unticks the row so Proceed PO orders it', () => {
    const onKeep = vi.fn(); const onOrderPo = vi.fn();
    renderPanel(bolster, vi.fn(), { onKeep, onOrderPo });
    fireEvent.click(screen.getByRole('button', { name: 'Keep this transfer' }));
    expect(onKeep).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Order a PO instead' }));
    expect(onOrderPo).toHaveBeenCalledWith(bolster);
    const off = withoutRowPicks(NO_PICKS, bolster);
    expect(coverBySoItem(data, off).has('a')).toBe(false);
    expect(transferSummary({ enabled: true, skus: [bolster], sofaSets: [] }, off).moved).toBe(0);
  });
  test('with nothing picked both buttons are off', () => {
    renderPanel(bolster, vi.fn(), { picks: withoutRowPicks(NO_PICKS, bolster) });
    expect((screen.getByRole('button', { name: 'Keep this transfer' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Order a PO instead' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the approve dialog', () => {
  test('groups by route and creates the transfers on approve', async () => {
    authedFetch.mockResolvedValueOnce({
      created: [{ id: 't1', transferNo: 'HC-ST-2612-001', fromWarehouseId: 'KL', toWarehouseId: 'SRW', units: 9 }, { id: 't2', transferNo: 'HC-ST-2612-002', fromWarehouseId: 'PG', toWarehouseId: 'SRW', units: 2 }],
      failed: [],
    });
    const onDone = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MrpTransferDialog data={data} picks={NO_PICKS} proceedBefore={13} proceedAfter={10} onMove={() => undefined} onSofaOn={() => undefined} onClose={() => undefined} onDone={onDone} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Approve 2 stock transfers')).toBeTruthy();
    expect(screen.getByText('13 to 10 lines')).toBeTruthy();
    fireEvent.click(screen.getByText('Approve and create 2 transfers'));
    await waitFor(() => expect(screen.getByText('2 stock transfers created')).toBeTruthy());
    expect(screen.getByText('HC-ST-2612-001')).toBeTruthy();
    const [url, init] = authedFetch.mock.calls[0]! as [string, { body: string }];
    expect(url).toBe('/mrp/transfer-suggestions/approve');
    expect(JSON.parse(init.body)).toMatchObject({ moves: [{ fromWarehouseId: 'KL', qty: 9 }], sofaSets: [{ batchNo: 'HC-PO-1' }], notes: 'MRP shortage SRW WAREHOUSE' });
    expect(onDone).toHaveBeenCalled();
  });
  test('route cards keep their height in the scrolling list (18 routes squashed them to slivers)', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MrpTransferDialog data={data} picks={NO_PICKS} proceedBefore={13} proceedAfter={10} onMove={() => undefined} onSofaOn={() => undefined} onClose={() => undefined} onDone={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const card = screen.getByText('KL WAREHOUSE', { selector: 'b' }).closest('div.rounded-md') as HTMLElement;
    expect(card.className).toContain('shrink-0');
  });
  test('a partial result names the route that was not created', async () => {
    authedFetch.mockResolvedValueOnce({
      created: [{ id: 't1', transferNo: 'HC-ST-2612-001', fromWarehouseId: 'KL', toWarehouseId: 'SRW', units: 9 }],
      failed: [{ fromWarehouseId: 'PG', toWarehouseId: 'SRW', error: 'strict_batch: CODY-1A needs 1 from batch HC-PO-1 at the source, found 0' }],
      partial: true,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MrpTransferDialog data={data} picks={NO_PICKS} proceedBefore={13} proceedAfter={10} onMove={() => undefined} onSofaOn={() => undefined} onClose={() => undefined} onDone={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('Approve and create 2 transfers'));
    await waitFor(() => expect(screen.getByText(/1 stock transfer created, 1 not created/)).toBeTruthy());
    expect(screen.getByText(/PG WAREHOUSE to SRW WAREHOUSE was not created/)).toBeTruthy();
  });
});

describe('warehouse only (default) vs all locations', () => {
  test('display sources drop out; a SKU or sofa set that needs a display is not suggested', () => {
    const shelfOnly: SkuTransferSuggestion = { ...bolster, id: 'sku|SRW|SHELF|', sources: [bolster.sources[1]!] };
    const displaySofa: SofaTransferSuggestion = { ...sofa, id: 'sofa|d', modules: [{ ...sofa.modules[0]!, moves: [{ fromWarehouseId: 'KLD', fromWarehouseCode: 'KL DISPLAY', fromKind: 'display', qty: 1 }] }] };
    const w = warehouseOnlyTransfers({ enabled: true, skus: [bolster, shelfOnly], sofaSets: [sofa, displaySofa] })!;
    expect(w.skus.map((s) => [s.id, s.sources.map((x) => x.warehouseId)])).toEqual([[bolster.id, ['KL']]]);
    expect(w.sofaSets.map((s) => s.id)).toEqual([sofa.id]);
  });
  test('a disabled answer passes through', () => {
    expect(warehouseOnlyTransfers({ enabled: false, skus: [], sofaSets: [] })).toEqual({ enabled: false, skus: [], sofaSets: [] });
  });
});

const SHORT_LINES = [...bolster.lines.map((l) => [l.soItemId, l.shortageQty] as const), ...sofa.modules.map((m) => [m.soItemId, m.shortageQty] as const)];
const proceedLines = (picks: TransferPicks): number => {
  const cover = coverBySoItem(data, picks);
  return SHORT_LINES.filter(([id, short]) => (cover.get(id) ?? 0) < short).length;
};

function Harness({ onApprove }: { onApprove: (body: unknown) => void }) {
  const [picks, setPicks] = useState<TransferPicks>(NO_PICKS);
  authedFetch.mockImplementation((_url: string, init: { body: string }) => { onApprove(JSON.parse(init.body)); return Promise.resolve({ created: [], failed: [] }); });
  return (
    <MrpTransferDialog
      data={data}
      picks={picks}
      proceedBefore={SHORT_LINES.length}
      proceedAfter={proceedLines(picks)}
      onMove={(id, from, qty) => setPicks((p) => ({ ...p, qty: { ...p.qty, [moveKey(id, from)]: qty } }))}
      onSofaOn={(id, on) => setPicks((p) => { const off = new Set(p.sofaOff); if (on) off.delete(id); else off.add(id); return { ...p, sofaOff: off }; })}
      onClose={() => undefined}
      onDone={() => undefined}
    />
  );
}

const renderHarness = () => {
  const onApprove = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><Harness onApprove={onApprove} /></MemoryRouter>
    </QueryClientProvider>,
  );
  return onApprove;
};
const approveBtn = () => screen.getByRole('button', { name: /^Approve and create|^Creating/ }) as HTMLButtonElement;

describe('the approve dialog lets the user choose', () => {
  test('every line and route starts ticked', () => {
    renderHarness();
    expect((screen.getByLabelText('Create AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Tick every line PG WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('4 to 0 lines')).toBeTruthy();
  });
  test('unticking a line drops it from the approve body and raises Proceed PO lines', async () => {
    const onApprove = renderHarness();
    fireEvent.click(screen.getByLabelText('Create AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE'));
    expect(screen.getByText('4 to 2 lines')).toBeTruthy();
    expect(screen.getByText('2 of 11')).toBeTruthy();
    expect(screen.getByText('Approve and create 1 transfer')).toBeTruthy();
    fireEvent.click(approveBtn());
    await waitFor(() => expect(onApprove).toHaveBeenCalled());
    expect(onApprove.mock.calls[0]![0]).toMatchObject({ moves: [], sofaSets: [{ suggestionId: sofa.id }] });
  });
  test('ticking it again restores its qty', () => {
    renderHarness();
    const box = screen.getByLabelText('Create AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE');
    fireEvent.click(box);
    fireEvent.click(box);
    expect((screen.getByLabelText('Qty AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).value).toBe('9');
    expect(screen.getByText('4 to 0 lines')).toBeTruthy();
  });
  test('editing a qty changes the approve body and the Proceed PO line count', async () => {
    const onApprove = renderHarness();
    const qty = screen.getByLabelText('Qty AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE');
    fireEvent.change(qty, { target: { value: '1' } });
    expect(screen.getByText('4 to 1 lines')).toBeTruthy();
    fireEvent.click(approveBtn());
    await waitFor(() => expect(onApprove).toHaveBeenCalled());
    expect(onApprove.mock.calls[0]![0]).toMatchObject({ moves: [{ suggestionId: bolster.id, fromWarehouseId: 'KL', qty: 1 }] });
  });
  test('a qty stays within 1 and the suggested qty; only the tick removes a line', () => {
    renderHarness();
    const qty = () => screen.getByLabelText('Qty AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement;
    const box = () => screen.getByLabelText('Create AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement;
    fireEvent.change(qty(), { target: { value: '0' } });
    expect(qty().value).toBe('1');
    expect(box().checked).toBe(true);
    fireEvent.change(qty(), { target: { value: '50' } });
    expect(qty().value).toBe('9');
    fireEvent.change(qty(), { target: { value: '' } });
    expect(qty().value).toBe('');
    expect(box().checked).toBe(true);
    fireEvent.change(qty(), { target: { value: '4' } });
    expect(qty().value).toBe('4');
    fireEvent.click(box());
    expect(qty().disabled).toBe(true);
  });
  test('on a phone the order and stock facts sit under the item, so the Qty column stays on screen', () => {
    renderHarness();
    const row = screen.getByLabelText('Qty AK-BOLSTER KL WAREHOUSE to SRW WAREHOUSE').closest('tr')!;
    const narrow = within(row).getByTestId('line-facts-narrow');
    expect(narrow.className).toContain('sm:hidden');
    expect(narrow.textContent).toContain('Dead 9');
    expect([...row.querySelectorAll('td')].filter((td) => td.className.includes('sm:table-cell'))).toHaveLength(2);
  });
  test('unticking a route header drops all its lines', () => {
    renderHarness();
    fireEvent.click(screen.getByLabelText('Tick every line PG WAREHOUSE to SRW WAREHOUSE'));
    expect((screen.getByLabelText('Create CODY-1A PG WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Create CODY-2S PG WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText('4 to 2 lines')).toBeTruthy();
    expect(screen.getByText('Approve and create 1 transfer')).toBeTruthy();
  });
  test('a sofa set toggles as one and has no qty box', () => {
    renderHarness();
    expect(screen.queryByLabelText('Qty CODY-1A PG WAREHOUSE to SRW WAREHOUSE')).toBeNull();
    fireEvent.click(screen.getByLabelText('Create CODY-1A PG WAREHOUSE to SRW WAREHOUSE'));
    expect((screen.getByLabelText('Create CODY-2S PG WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText('Create CODY-2S PG WAREHOUSE to SRW WAREHOUSE'));
    expect((screen.getByLabelText('Create CODY-1A PG WAREHOUSE to SRW WAREHOUSE') as HTMLInputElement).checked).toBe(true);
  });
  test('clear disables Approve; select all ticks everything again', () => {
    renderHarness();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(approveBtn().disabled).toBe(true);
    expect(screen.getByText('4 to 4 lines')).toBeTruthy();
    expect(screen.getByText('0 units')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(approveBtn().disabled).toBe(false);
    expect(screen.getByText('4 to 0 lines')).toBeTruthy();
  });
});

describe('advice chips in the table rows', () => {
  test('a picked move says how many, from where and which stock', () => {
    expect(skuAdvice(bolster, NO_PICKS)).toEqual({ suggestionId: bolster.id, picked: true, text: 'Transfer 9 from KL WAREHOUSE (Dead 9)' });
  });
  test('a move set to 0 still says a transfer is possible', () => {
    const picks = { qty: { [moveKey(bolster.id, 'KL')]: 0 }, sofaOff: new Set<string>() };
    expect(skuAdvice(bolster, picks)?.text).toBe('Transfer possible: 9 at KL WAREHOUSE, 5 at KL DISPLAY');
  });
  test('warehouse-only view: display stock it hides is named on the row', () => {
    expect(hiddenDisplayAdvice(bolster)?.text).toBe('Display stock: 5 at KL DISPLAY (All locations)');
    expect(hiddenDisplayAdvice({ ...bolster, sources: bolster.sources.filter((src) => src.kind === 'warehouse') })).toBeNull();
  });
  test('nothing free anywhere: no chip', () => {
    const none: SkuTransferSuggestion = { ...bolster, sources: [{ ...bolster.sources[0]!, free: 0, dead: 0, buffer: 0, suggestedQty: 0 }] };
    expect(skuAdvice(none, NO_PICKS)).toBeNull();
  });
  test('a sofa set names its source and batch; a set that cannot move has no chip', () => {
    expect(sofaAdvice(sofa, NO_PICKS)?.text).toBe('Set from PG WAREHOUSE, Batch HC-PO-1');
    expect(sofaAdvice({ ...sofa, ok: false, batchNo: null, reason: 'No single batch' }, NO_PICKS)).toBeNull();
  });
  test('each SO line the picks cover gets its own chip, earliest delivery first', () => {
    const picks = { qty: { [moveKey(bolster.id, 'KL')]: 3 }, sofaOff: new Set([sofa.id]) };
    const m = lineAdviceBySoItem(data, picks);
    expect(m.get('a')?.text).toBe('Transfer 1 from KL WAREHOUSE');
    expect(m.get('b')?.text).toBe('Transfer 2 from KL WAREHOUSE');
    expect(m.has('m1')).toBe(false);
  });
});
