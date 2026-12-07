/* What a card payment's money cost (payment-charges-read): its share of the
   merchant-report lines it was matched with in Merchant Recon, the lines' fees
   plus their shares of the report's statement charge; lines matched together
   share one cost over their gross, and one line paid by two payments splits it
   by amount. The report's own reading of it is pinned in collectionReport.test.ts. */

import { describe, expect, test } from 'vitest';
import { paymentCharges } from '../src/scm/lib/payment-charges-read';

describe('what card money cost, line by line', () => {
  test('one line paid by two payments splits its cost by amount', () => {
    const charges = paymentCharges(
      [{ id: 1, leadId: null, acquirer: 'MBB', grossSen: 10_000, feeSen: 250, statementShareSen: 50 }],
      [{ rowId: 1, paymentId: 'a', amountSen: 6_000 }, { rowId: 1, paymentId: 'b', amountSen: 4_000 }],
    );
    expect(charges.get('a')).toEqual({ chargeSen: 180, acquirer: 'MBB' });
    expect(charges.get('b')).toEqual({ chargeSen: 120, acquirer: 'MBB' });
  });

  test('a line with no gross costs nothing rather than dividing by zero', () => {
    const charges = paymentCharges([{ id: 1, leadId: null, acquirer: 'GHL', grossSen: 0, feeSen: 5_400, statementShareSen: 0 }], [{ rowId: 1, paymentId: 'a', amountSen: 0 }]);
    expect(charges.get('a')).toEqual({ chargeSen: 0, acquirer: 'GHL' });
  });
});
