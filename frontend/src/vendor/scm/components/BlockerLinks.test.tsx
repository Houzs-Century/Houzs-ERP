/* HC-0298: a refused SKU-code rename said only "try again". It now gives the
   backend's reason and a link, which the user clicks, to the record in the way. */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { SaveFailedError, skuSaveBlocker } from '../lib/save-blocker';
import { saveStagedEdits } from '../../../pages/scm-v2/products/SkuEditRow';
import { MessageWithLinks } from './BlockerLinks';

const conflictBody = JSON.stringify({
  error: 'rename_binding_conflict',
  reason: '"DREAM MATT (Q)" already has its own supplier price under Alpha Bedding, and this SKU has one too.',
  conflicts: [{ supplierId: 'sup-a', supplierName: 'Alpha Bedding', bindingId: 'b-new', itemCode: 'DREAM MATT (Q)' }],
});

describe('a blocked SKU rename', () => {
  test('a binding conflict links to that supplier\'s SKU Pricing tab', () => {
    const b = skuSaveBlocker(conflictBody)!;
    render(<MessageWithLinks message={b.message} links={b.links} />);
    expect(screen.getByText(/already has its own supplier price under Alpha Bedding/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open Alpha Bedding - SKU Pricing' });
    expect(link.getAttribute('href')).toBe('/scm/suppliers/sup-a?tab=sku-pricing');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  test('a code another SKU uses links to that SKU', () => {
    const b = skuSaveBlocker(JSON.stringify({ error: 'duplicate_code', reason: 'x', existingSku: { id: 'sku-2', code: 'DREAM MATT (Q)' } }))!;
    expect(b.links).toEqual([{ href: '/scm/products?q=DREAM%20MATT%20(Q)', label: 'Open the SKU DREAM MATT (Q)' }]);
  });

  test('any other failure has no link', () => {
    expect(skuSaveBlocker(JSON.stringify({ error: 'update_failed', reason: 'x' }))).toBeNull();
    expect(skuSaveBlocker('not json')).toBeNull();
  });

  test('the bulk save keeps the link for the row that failed', async () => {
    const b = skuSaveBlocker(conflictBody)!;
    const { failures } = await saveStagedEdits({ 'sku-1': { code: 'DREAM MATT (Q)' } }, async () => {
      throw new SaveFailedError(b.message, b.links);
    });
    expect(failures).toEqual([{ id: 'sku-1', message: b.message, links: b.links }]);
  });
});
