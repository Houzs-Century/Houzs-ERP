import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createUnansweredKey } from '../../../lib/idempotency';

const h = vi.hoisted(() => ({ sent: [] as Array<{ idempotencyKey?: string }>, outcome: null as unknown }));

vi.mock('react-router-dom', () => ({ Link: () => null, useNavigate: () => () => undefined }));
vi.mock('../../../vendor/scm/components/PromptDialog', () => ({ usePrompt: () => async () => 'Broken leg' }));
vi.mock('../../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../vendor/scm/lib/mutation-error', () => ({ writeFailed: () => undefined }));
vi.mock('../../../vendor/scm/lib/stock-queries', () => ({
  useStockAdjustment: () => ({
    isPending: false,
    mutate: (body: { idempotencyKey?: string }, cb: { onSuccess: (r: { id: string }) => void; onError: (e: unknown) => void }) => {
      h.sent.push(body);
      if (h.outcome) cb.onError(h.outcome);
      else cb.onSuccess({ id: 'adj-1' });
    },
  }),
}));

import { useWriteOffAction } from './DsActions';
import type { DsTag } from '../../../vendor/scm/lib/dead-stock-queries';

const tag = { dsNo: 'DS-1', status: 'IN_STOCK', warehouseId: 'w1', freeQty: 1, itemCode: 'SOFA', unitCostSen: 100, condition: 'GOOD' } as unknown as DsTag;

describe('write off a display piece', () => {
  beforeEach(() => { h.sent = []; h.outcome = null; });
  const press = async (run: (t: DsTag) => Promise<void>) => { await act(async () => { await run(tag); }); };

  test('pressing again after no answer sends the same key', async () => {
    const { result } = renderHook(() => useWriteOffAction());
    h.outcome = new Error('The request took too long');
    await press(result.current.run);
    h.outcome = null;
    await press(result.current.run);
    expect(h.sent[0].idempotencyKey).toBeTruthy();
    expect(h.sent[1].idempotencyKey).toBe(h.sent[0].idempotencyKey);
  });

  test('a second genuine write-off after a saved one is a new request', async () => {
    const { result } = renderHook(() => useWriteOffAction());
    await press(result.current.run);
    await press(result.current.run);
    expect(h.sent[1].idempotencyKey).not.toBe(h.sent[0].idempotencyKey);
  });
});

describe('createUnansweredKey', () => {
  const mk = () => { let n = 0; return createUnansweredKey(() => `k${++n}`); };
  test('a refusal frees the key, so the same press works once the cause is fixed', () => {
    const k = mk();
    expect(k.keyFor({ a: 1 })).toBe('k1');
    k.failed({ status: 409, body: '{"error":"ds_held"}' });
    expect(k.keyFor({ a: 1 })).toBe('k2');
  });
  test('still running, a 5xx or no answer keeps it; changed content gets its own', () => {
    const k = mk();
    k.keyFor({ a: 1 });
    k.failed({ status: 409, body: '{"error":"idempotency_in_flight"}' });
    k.failed({ status: 503, body: '' });
    k.failed(new Error('Network error'));
    expect(k.keyFor({ a: 1 })).toBe('k1');
    expect(k.keyFor({ a: 2 })).toBe('k2');
  });
});
