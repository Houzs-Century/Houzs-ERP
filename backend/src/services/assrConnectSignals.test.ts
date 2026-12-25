import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../types';

vi.mock('./connect', async (orig) => ({
  ...(await orig<typeof import('./connect')>()),
  isConnectConfigured: vi.fn(() => true),
  postConnectContact: vi.fn(async () => ({ ok: true, httpCode: 200, error: null })),
}));

import { signalServiceCase } from './assrConnectSignals';
import { isConnectConfigured, postConnectContact } from './connect';

type CaseRow = { assr_no: string | null; customer_name: string | null; phone: string | null } | null;

const envWith = (row: CaseRow, fail = false) =>
  ({
    DB: {
      prepare: () => ({
        bind: () => ({
          first: async () => {
            if (fail) throw new Error('db down');
            return row;
          },
        }),
      }),
    },
  }) as unknown as Env;

const CASE = { assr_no: 'ASSR/2612-004', customer_name: 'JONG HIN FATT', phone: '+60123456789' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isConnectConfigured).mockReturnValue(true);
});

describe('Service Case stage signals to Houzs Connect', () => {
  it('a completed leg fires Service Leg Completed carrying only the case number', async () => {
    await signalServiceCase(envWith(CASE), 7, 'leg_completed');
    expect(postConnectContact).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postConnectContact).mock.calls[0][1]).toEqual({
      phone: '+60123456789', name: 'JONG HIN FATT', automation: 'Service Leg Completed',
      attributes: { assr_no: 'ASSR/2612-004' },
    });
  });

  it('a closed case fires Service Case Closed', async () => {
    await signalServiceCase(envWith(CASE), 7, 'case_closed');
    expect(vi.mocked(postConnectContact).mock.calls[0][1].automation).toBe('Service Case Closed');
  });

  it('fires nothing without a usable phone', async () => {
    await signalServiceCase(envWith({ ...CASE, phone: '' }), 7, 'case_closed');
    expect(postConnectContact).not.toHaveBeenCalled();
  });

  it('fires nothing when Connect is not configured', async () => {
    vi.mocked(isConnectConfigured).mockReturnValueOnce(false);
    await signalServiceCase(envWith(CASE), 7, 'leg_completed');
    expect(postConnectContact).not.toHaveBeenCalled();
  });

  it('never throws into the case write', async () => {
    await expect(signalServiceCase(envWith(CASE, true), 7, 'case_closed')).resolves.toBeUndefined();
    vi.mocked(postConnectContact).mockRejectedValueOnce(new Error('down'));
    await expect(signalServiceCase(envWith(CASE), 7, 'case_closed')).resolves.toBeUndefined();
  });
});
