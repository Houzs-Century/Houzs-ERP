import { describe, expect, test } from 'vitest';
import backendSource from '../../../../../backend/src/scm/lib/dp-delivery-message.ts?raw';
import type { PlanningOrder, SendMessageKind } from './delivery-planning-queries';
import { dpCapableKind, isDpDelivery, messageDocLabel } from './dp-message';

const KINDS: SendMessageKind[] = [
  'delivery', 'amend', 'reminder_1', 'reminder_2', 'reminder_3', 'driver_info', 'delivery_completed',
  'balance_reminder', 'postpone', 'overdue_order', 'postage', 'eastmy_prep', 'eastmy_shipped', 'eastmy_arrived', 'assr_arrangement',
];

const dp = (over: Partial<PlanningOrder>): PlanningOrder =>
  ({ row_type: 'dp', dp_job_type: 'DELIVERY', so_doc_no: 'DP:abc', dp_no: 'DP-261201-AAA01', debtor_name: 'Test Customer', ...over } as unknown as PlanningOrder);

describe('DP delivery messages', () => {
  test('the board offers exactly the kinds the backend sends', () => {
    const block = /DP_SEND_KINDS[^[]*\[([^\]]*)\]/.exec(backendSource)?.[1] ?? '';
    const backend = [...block.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]).sort();
    expect(backend.length).toBeGreaterThan(0);
    expect(KINDS.filter(dpCapableKind).sort()).toEqual(backend);
  });

  test('only a DP order that delivers to a customer can be messaged', () => {
    expect(isDpDelivery(dp({}))).toBe(true);
    expect(isDpDelivery(dp({ dp_job_type: 'SETUP' } as Partial<PlanningOrder>))).toBe(false);
    expect(isDpDelivery(dp({ row_type: 'so' }))).toBe(false);
  });

  test('staff read the DP number, never the internal key', () => {
    expect(messageDocLabel(dp({}))).toBe('DP-261201-AAA01');
    expect(messageDocLabel(dp({ dp_no: null } as Partial<PlanningOrder>))).toBe('DP order for Test Customer');
  });
});
