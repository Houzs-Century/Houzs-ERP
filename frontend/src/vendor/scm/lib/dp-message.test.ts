import { describe, expect, test } from 'vitest';
import type { PlanningOrder } from './delivery-planning-queries';
import { isDpDelivery, messageDocLabel } from './dp-message';

const dp = (over: Partial<PlanningOrder>): PlanningOrder =>
  ({ row_type: 'dp', dp_job_type: 'DELIVERY', so_doc_no: 'DP:abc', dp_no: 'DP-261201-AAA01', debtor_name: 'Test Customer', ...over } as unknown as PlanningOrder);

describe('DP delivery messages', () => {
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
