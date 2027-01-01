/* HC-0298: a refused SKU-code rename said only "try again". It now gives the
   backend's reason and a link, which the user clicks, to the record in the way. */

import { render, screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { SaveFailedError, groupSaveFailures, skuSaveBlocker, type SaveFailure } from '../lib/save-blocker';
import { saveStagedEdits } from '../../../pages/scm-v2/products/SkuEditRow';
import { FailureGroups, MessageWithLinks } from './BlockerLinks';
import { NotifyDialog } from './NotifyDialog';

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
      throw new SaveFailedError(b.message, b.links, b.group, b.clashes ?? []);
    });
    expect(failures).toEqual([{ id: 'sku-1', message: b.message, links: b.links, group: b.group, clashes: [], newCode: 'DREAM MATT (Q)' }]);
  });
});

describe('several SKUs blocked at once', () => {
  const blocked = (n: number): SaveFailure => {
    const b = skuSaveBlocker(conflictBody)!;
    return { id: `sku-${n}`, message: `Change not saved — rename ${n} blocked`, links: b.links, group: b.group, newCode: `DREAM MATT ${n} (Q)` };
  };
  const codeOf = (id: string) => `AKEMI ${id.toUpperCase()}`;

  test('one supplier blocking five SKUs is one reason, five SKUs and one link', () => {
    const groups = groupSaveFailures([1, 2, 3, 4, 5].map(blocked), codeOf);
    expect(groups).toHaveLength(1);
    expect(groups[0].text).toMatch(/^The new codes below already have their own supplier price under Alpha Bedding/);
    expect(groups[0].skus.map((k) => k.code)).toEqual(['AKEMI SKU-1', 'AKEMI SKU-2', 'AKEMI SKU-3', 'AKEMI SKU-4', 'AKEMI SKU-5']);
    render(<FailureGroups groups={groups} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText(/AKEMI SKU-3 -> DREAM MATT 3 \(Q\)/)).toBeTruthy();
  });

  test('different causes stay apart, and a cause met once keeps its own message', () => {
    const other: SaveFailure = { id: 'sku-9', message: 'Change not saved — Price 2 still shows RM 1.00.', links: [], group: null, newCode: null };
    const groups = groupSaveFailures([blocked(1), other, blocked(2)], codeOf);
    expect(groups.map((g) => g.skus.length)).toEqual([2, 1]);
    expect(groups[1].text).toBe(other.message);
    const single = groupSaveFailures([blocked(7)], codeOf);
    expect(single[0].text).toBe('Change not saved — rename 7 blocked');
  });

  test('a long message scrolls inside the dialog, so OK stays on screen', () => {
    render(<NotifyDialog title="Saved 0 of 5 SKUs." body="x" onClose={() => undefined} />);
    expect(screen.getByText('x').style.overflowY).toBe('auto');
    expect(screen.getByRole('dialog').style.maxHeight).toContain('100vh');
  });
});
