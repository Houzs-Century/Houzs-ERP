import { describe, expect, test } from 'vitest';
import { transferRackChanges } from '../src/scm/lib/transfer-rack-changes';

const label = (id: string) => ({ 'r-a': 'A1.1', 'r-b': 'B2.1' } as Record<string, string>)[id] ?? id;

describe('transferRackChanges', () => {
  test('a moved rack is one History row naming the SKU and both racks', () => {
    expect(transferRackChanges(
      [{ item_code: 'XAMMAR-2A(RHF)', rack_id: 'r-a' }, { item_code: 'XAMMAR-L(LHF)', rack_id: null }],
      [{ item_code: 'XAMMAR-2A(RHF)', rack_id: 'r-b' }, { item_code: 'XAMMAR-L(LHF)', rack_id: null }],
      label,
    )).toEqual([{ field: 'rack', from: 'XAMMAR-2A(RHF): A1.1', to: 'XAMMAR-2A(RHF): B2.1' }]);
  });

  test('setting and clearing a rack read as No rack on the empty side', () => {
    expect(transferRackChanges([{ item_code: 'X', rack_id: null }], [{ item_code: 'X', rack_id: 'r-a' }], label))
      .toEqual([{ field: 'rack', from: 'X: No rack', to: 'X: A1.1' }]);
    expect(transferRackChanges([{ item_code: 'X', rack_id: 'r-a' }], [{ item_code: 'X', rack_id: null }], label))
      .toEqual([{ field: 'rack', from: 'X: A1.1', to: 'X: No rack' }]);
  });

  test('no rack change, no rows; a rack id the label map lacks prints as itself', () => {
    expect(transferRackChanges([{ item_code: 'X', rack_id: 'r-a' }], [{ item_code: 'X', rack_id: 'r-a' }], label)).toEqual([]);
    expect(transferRackChanges([{ item_code: 'X', rack_id: null }], [{ item_code: 'X', rack_id: 'r-z' }], label))
      .toEqual([{ field: 'rack', from: 'X: No rack', to: 'X: r-z' }]);
  });

  test('lines that are not the same SKU at the same place are not paired', () => {
    expect(transferRackChanges([{ item_code: 'X', rack_id: 'r-a' }], [{ item_code: 'Y', rack_id: 'r-b' }], label)).toEqual([]);
  });
});
