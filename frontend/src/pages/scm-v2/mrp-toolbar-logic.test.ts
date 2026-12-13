import { describe, expect, test } from 'vitest';
import {
  activePreset, dateButtonLabel, groupWarehouses, parseWarehouseParam, presetRange, serverWarehouseId, warehouseButtonLabel,
} from './mrp-toolbar-logic';

const TODAY = '2026-12-10';

describe('MRP date filter', () => {
  test('presets map to From/To windows', () => {
    expect(presetRange('last7', TODAY)).toEqual({ from: '2026-12-04', to: '2026-12-10' });
    expect(presetRange('next7', TODAY)).toEqual({ from: '2026-12-10', to: '2026-12-16' });
    expect(presetRange('next30', TODAY)).toEqual({ from: '2026-12-10', to: '2027-01-08' });
    expect(presetRange('thisMonth', TODAY)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(presetRange('overdue', TODAY)).toEqual({ from: '', to: '2026-12-09' });
    expect(presetRange('any', TODAY)).toEqual({ from: '', to: '' });
  });

  test('the button names the date basis and the range', () => {
    expect(dateButtonLabel('delivery', '', '', TODAY)).toBe('Delivery date: Any');
    expect(dateButtonLabel('processing', '2026-12-01', '2026-12-31', TODAY)).toBe('Processing date: This month');
    expect(dateButtonLabel('soDate', '2026-11-03', '', TODAY)).toBe('SO date: 2026-11-03 to ...');
    expect(activePreset('2026-11-03', '', TODAY)).toBeNull();
  });
});

describe('MRP warehouse multi-select', () => {
  const whs = [
    { id: '1', code: 'KL WAREHOUSE', name: 'KL' },
    { id: '2', code: 'KL DISPLAY', name: 'KL display' },
    { id: '3', code: 'KELANA.J SHOWROOM', name: 'Kelana' },
    { id: '4', code: 'KL SERVICE', name: 'Service' },
    { id: '5', code: 'PG WAREHOUSE', name: 'Penang' },
  ];

  test('locations are grouped and searchable', () => {
    expect(groupWarehouses(whs, '').map((g) => [g.title, g.items.map((w) => w.code)])).toEqual([
      ['Warehouses', ['KL WAREHOUSE', 'PG WAREHOUSE']],
      ['Showrooms and display', ['KELANA.J SHOWROOM', 'KL DISPLAY']],
      ['Service', ['KL SERVICE']],
    ]);
    expect(groupWarehouses(whs, 'pg').map((g) => g.items.map((w) => w.code))).toEqual([['PG WAREHOUSE']]);
  });

  test('picks never change the server request, so ticking a box does not reload the plan', () => {
    expect(serverWarehouseId([])).toBe('all');
    expect(serverWarehouseId(['1'])).toBe('all');
    expect(serverWarehouseId(['1', '5'])).toBe('all');
  });

  test('button label and URL round trip', () => {
    expect(warehouseButtonLabel([], whs)).toBe('All');
    expect(warehouseButtonLabel(['5'], whs)).toBe('PG WAREHOUSE');
    expect(warehouseButtonLabel(['1', '5'], whs)).toBe('2 selected');
    expect(parseWarehouseParam('1, 5,')).toEqual(['1', '5']);
    expect(parseWarehouseParam(null)).toEqual([]);
  });
});
