import { describe, expect, test } from 'vitest';
import { humanApiError } from './authed-fetch';


const GENERIC_409 = 'That clashes with something already in the system. Please refresh and check.';
const body = (o: unknown) => JSON.stringify(o);

describe('over-receipt refusal reaches the operator', () => {
  test('qty_exceeds_remaining is a plain reason, not the generic 409', () => {
    const shown = humanApiError(409, body({
      error: 'qty_exceeds_remaining', poItemId: 'poi-1', requested: 1, remaining: 0,
    }));
    expect(shown).not.toBe(GENERIC_409);
    expect(shown).toMatch(/already .*received/i);
    expect(shown).toMatch(/refresh/i);
  });
});

describe('over-order refusal on a purchase order', () => {
  test('the server sentence about ordering is shown, not the receiving one', () => {
    const message = 'Only 2 of this sales-order line is still to be ordered, but 5 was entered. Lower the quantity to 2 or less.';
    const shown = humanApiError(409, body({ error: 'qty_exceeds_remaining', soItemId: 'soi-1', requested: 5, remaining: 2, message }));
    expect(shown).toBe(message);
  });
});

describe('HC-0311: adding by hand an item the PO already orders', () => {
  test('the server sentence naming the item and the PO is shown', () => {
    const message = 'DL-MP(K) is on HC-PO-2612-347. Use "From Purchase Order" to add it.';
    expect(humanApiError(409, body({ error: 'unlinked_po_lines', message }))).toBe(message);
  });

  test('a sentence too long to show still says what to do, not the generic 409', () => {
    const shown = humanApiError(409, body({ error: 'unlinked_po_lines', message: 'x'.repeat(300) }));
    expect(shown).not.toBe(GENERIC_409);
    expect(shown).toContain('From Purchase Order');
  });
});
