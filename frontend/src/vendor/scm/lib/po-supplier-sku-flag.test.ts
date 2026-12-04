import { describe, expect, it } from 'vitest';
import { supplierSkuFlagNotice, supplierSkuFlagText } from './po-supplier-sku-flag';

describe('supplierSkuFlagText', () => {
  it('names both SKUs when the item is linked under another one', () => {
    expect(supplierSkuFlagText({ kind: 'differs', lineSku: 'EG-C', linkedSku: 'EG-S' }))
      .toBe('Supplier SKU EG-C does not match this item. Its linked SKU for this supplier is EG-S.');
  });
  it('says the item has no link when there is none', () => {
    expect(supplierSkuFlagText({ kind: 'unlinked', lineSku: 'EG-C' }))
      .toBe('Supplier SKU EG-C is not linked to this item for this supplier. Check the item code.');
  });
});

describe('supplierSkuFlagNotice', () => {
  const flag = { kind: 'unlinked', lineSku: 'EG-C' } as const;
  it('is null when no line is flagged', () => {
    expect(supplierSkuFlagNotice([{ supplier_sku_flag: null }, {}, null])).toBeNull();
  });
  it('counts the flagged lines', () => {
    expect(supplierSkuFlagNotice([{ supplier_sku_flag: flag }])).toMatch(/^1 line has /);
    expect(supplierSkuFlagNotice([{ supplier_sku_flag: flag }, { supplier_sku_flag: flag }, {}])).toMatch(/^2 lines have /);
  });
});
