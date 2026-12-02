import { describe, expect, it } from 'vitest';
import { supplierSkuFlag, supplierSkuFlags, editedLineName } from '../src/scm/lib/po-line-supplier-sku-flag';

type Row = Record<string, unknown>;

function fakeSb(tables: Record<string, Row[]>, failing: readonly string[] = []) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return q; },
        in: (col: string, vs: readonly unknown[]) => { filters.push((r) => vs.includes(r[col])); return q; },
        filter: (col: string, _op: string, list: string) => { filters.push((r) => list.includes(String(r[col]))); return q; },
        order: () => q,
        range: () => q,
        then: (resolve: (v: { data: Row[] | null; error: { message: string } | null }) => unknown) =>
          resolve(failing.includes(table)
            ? { data: null, error: { message: 'boom' } }
            : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }),
      };
      return q;
    },
  };
}

const S_CODE = 'ERGOTEX FLEXMOTION-S MATT (S)';
const C_CODE = 'ERGOTEX FLEXMOTION-C MATT (S)';
const SUPPLIER = 'sup-nice-future';
const link = (item_code: string, supplier_sku: string | null, material_name: string, over: Row = {}): Row => ({
  material_kind: 'mfg_product', company_id: 1, supplier_id: SUPPLIER, item_code, supplier_sku, material_name, ...over,
});
const LINKS = [
  link(S_CODE, 'EG-FLEXMOTION-S MATT (S)', 'ERGOTEX FLEXMOTION-S MATTRESS (90X190X27CM)'),
  link(C_CODE, 'EG-FLEXMOTION-C MATT (S)', 'ERGOTEX FLEXMOTION-C MATTRESS (90X190X27CM)'),
];

describe('supplierSkuFlag', () => {
  it('agrees when the line carries the linked SKU, ignoring outer spaces', () => {
    expect(supplierSkuFlag(' EG-1 ', 'EG-1')).toBeNull();
  });
  it('never flags a line with no SKU', () => {
    expect(supplierSkuFlag(null, 'EG-1')).toBeNull();
    expect(supplierSkuFlag('  ', null)).toBeNull();
  });
  it('differs when the item is linked under another SKU', () => {
    expect(supplierSkuFlag('EG-C', 'EG-S')).toEqual({ kind: 'differs', lineSku: 'EG-C', linkedSku: 'EG-S' });
  });
  it('is unlinked when the item has no SKU for this supplier', () => {
    expect(supplierSkuFlag('EG-C', null)).toEqual({ kind: 'unlinked', lineSku: 'EG-C' });
  });
});

describe('supplierSkuFlags', () => {
  const line = (id: string, item_code: string, supplier_sku: string | null, material_kind: string | null = 'mfg_product') =>
    ({ id, item_code, supplier_sku, material_kind });

  it('flags HC-PO-2611-387: an uncatalogued item code carrying another item\'s SKU', async () => {
    const flags = await supplierSkuFlags(fakeSb({ supplier_material_bindings: LINKS }), {
      supplierId: SUPPLIER, companyId: 1,
      lines: [
        line('ok', S_CODE, 'EG-FLEXMOTION-S MATT (S)'),
        line('mixed', 'ERGOTEX FLEXMOTION-S MATTRESS (90X190X27CM)', 'EG-FLEXMOTION-C MATT (S)'),
        line('swapped', S_CODE, 'EG-FLEXMOTION-C MATT (S)'),
        line('blank', S_CODE, null),
        line('fabric', S_CODE, 'EG-FLEXMOTION-C MATT (S)', 'fabric'),
      ],
    });
    expect([...flags.keys()].sort()).toEqual(['mixed', 'swapped']);
    expect(flags.get('mixed')).toEqual({ kind: 'unlinked', lineSku: 'EG-FLEXMOTION-C MATT (S)' });
    expect(flags.get('swapped')).toEqual({ kind: 'differs', lineSku: 'EG-FLEXMOTION-C MATT (S)', linkedSku: 'EG-FLEXMOTION-S MATT (S)' });
  });

  it('reads only this supplier and this company', async () => {
    const other = [
      link(S_CODE, 'OTHER-SUPPLIER', 'x', { supplier_id: 'sup-other' }),
      link(S_CODE, 'OTHER-COMPANY', 'x', { company_id: 2 }),
    ];
    const flags = await supplierSkuFlags(fakeSb({ supplier_material_bindings: [...other, ...LINKS] }), {
      supplierId: SUPPLIER, companyId: 1, lines: [line('ok', S_CODE, 'EG-FLEXMOTION-S MATT (S)')],
    });
    expect(flags.size).toBe(0);
  });

  it('flags nothing when the PO has no supplier or the read fails', async () => {
    const lines = [line('swapped', S_CODE, 'EG-FLEXMOTION-C MATT (S)')];
    expect((await supplierSkuFlags(fakeSb({ supplier_material_bindings: LINKS }), { supplierId: null, companyId: 1, lines })).size).toBe(0);
    expect((await supplierSkuFlags(fakeSb({}, ['supplier_material_bindings']), { supplierId: SUPPLIER, companyId: 1, lines })).size).toBe(0);
  });
});

describe('editedLineName', () => {
  const prev = { item_code: S_CODE, material_name: 'ERGOTEX FLEXMOTION-S MATTRESS (90X190X27CM)', material_kind: 'mfg_product' };
  const products = [{ code: C_CODE, name: 'FLEXMOTION-C PRODUCT NAME', company_id: 1 }, { code: 'NO-LINK', name: 'NO LINK PRODUCT', company_id: 1 }];
  const sb = () => fakeSb({ supplier_material_bindings: LINKS, mfg_products: products });
  const run = (body: Row, supplierId: string | null = SUPPLIER) => editedLineName(sb(), { companyId: 1, supplierId, prev, body });

  it('takes the supplier link name when the code moves and the name was left alone', async () => {
    expect(await run({ itemCode: C_CODE, materialName: prev.material_name })).toBe('ERGOTEX FLEXMOTION-C MATTRESS (90X190X27CM)');
    expect(await run({ itemCode: C_CODE })).toBe('ERGOTEX FLEXMOTION-C MATTRESS (90X190X27CM)');
  });
  it('falls back to the product name when this supplier has no link', async () => {
    expect(await run({ itemCode: 'NO-LINK' })).toBe('NO LINK PRODUCT');
    expect(await run({ itemCode: C_CODE }, null)).toBe('FLEXMOTION-C PRODUCT NAME');
  });
  it('keeps a name the caller typed', async () => {
    expect(await run({ itemCode: C_CODE, materialName: 'ONE-OFF PURCHASE' })).toBeUndefined();
  });
  it('does nothing when the code did not move, or is not catalogued', async () => {
    expect(await run({ qty: 2 })).toBeUndefined();
    expect(await run({ itemCode: S_CODE })).toBeUndefined();
    expect(await run({ itemCode: 'TYPED FREE TEXT' })).toBeUndefined();
  });
});
