import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useState } from 'react';
import type { MfgProductRow } from '../../../vendor/scm/lib/mfg-products-queries';
import { PackCells } from './PackCells';
import { stageRowEdit, type ProductEditPatch } from './SkuEditRow';

const row: MfgProductRow = { id: 'p1', code: 'PIL', name: 'Pillow', category: 'ACCESSORY', base_price_sen: null, price1_sen: null, status: 'ACTIVE', unit_m3_milli: 0, pack_weight_g: 1400, pack_length_mm: null, pack_width_mm: null, pack_height_mm: null };
let pending: Record<string, ProductEditPatch> = {};
function Table() {
  const [now, setNow] = useState<Record<string, ProductEditPatch>>({});
  pending = now;
  return <table><tbody><tr><PackCells row={row} patch={now.p1} onStage={(id, patch) => setNow((was) => stageRowEdit(was, row, id, patch))} /></tr></tbody></table>;
}
const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string, to: Element | null = null) => { fireEvent.change(box(name), { target: { value } }); fireEvent.blur(box(name), { relatedTarget: to }); };
afterEach(cleanup);

it('stages a weight, drops it when it is typed back, and refuses a wrong one', () => {
  render(<Table />);
  expect(box('Weight of PIL (kg)').value).toBe('1.40');
  type('Weight of PIL (kg)', '1.55');
  expect(pending).toEqual({ p1: { packWeightG: 1550 } });
  type('Weight of PIL (kg)', '1.4');
  expect(pending).toEqual({});
  type('Weight of PIL (kg)', 'abc');
  expect(box('Weight of PIL (kg)').value).toBe('1.40');
  type('Weight of PIL (kg)', '');
  expect(pending).toEqual({ p1: { packWeightG: null } });
});

it('stages a size once all three sides are typed', () => {
  render(<Table />);
  type('Length of PIL (cm)', '60', box('Width of PIL (cm)'));
  type('Width of PIL (cm)', '40', box('Height of PIL (cm)'));
  expect(pending).toEqual({});
  type('Height of PIL (cm)', '14.5');
  expect(pending).toEqual({ p1: { packSizeMm: [600, 400, 145] } });
  type('Width of PIL (cm)', '');
  expect(box('Width of PIL (cm)').value).toBe('40');
});
