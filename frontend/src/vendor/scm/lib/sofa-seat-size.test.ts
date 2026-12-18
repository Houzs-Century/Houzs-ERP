import { describe, expect, it } from 'vitest';
import { seatCm, seatInchesOf, seatLabelOf, seatSizeRows, seatSizeText } from './sofa-seat-size';

describe('seat size on the PO sofa layout (owner 2026-12-17, 1" = 2.5 cm)', () => {
  it('converts at 1" = 2.5 cm, rounded to the cm', () => {
    expect(seatCm(22)).toBe(55);
    expect(seatCm(24)).toBe(60);
    expect(seatCm(26)).toBe(65);
    expect(seatCm(28)).toBe(70);
    expect(seatSizeText(24)).toBe('24" (60 cm)');
  });

  it('reads seatSize, then its aliases seatHeight / depth, then the POS summary', () => {
    expect(seatInchesOf({ seatSize: '26' })).toBe(26);
    expect(seatInchesOf({ seatHeight: '24' })).toBe(24);
    expect(seatInchesOf({ depth: '28"' })).toBe(28);
    expect(seatInchesOf({ seatHeight: 22 })).toBe(22);
    expect(seatInchesOf({ summary: 'L(LHF) + 2A(RHF) · 24" · EZ/Colour KIV' })).toBe(24);
  });

  it('never invents a seat size the order does not carry', () => {
    expect(seatInchesOf({})).toBeNull();
    expect(seatInchesOf(null)).toBeNull();
    expect(seatInchesOf({ seatHeight: '' })).toBeNull();
    expect(seatInchesOf({ summary: 'KOBE 3S' })).toBeNull();
    expect(seatLabelOf([{ moduleId: '1A(LHF)', inches: null }])).toBeNull();
  });

  it('labels one size with its cm, and names both when a sofa mixes two', () => {
    expect(seatLabelOf([{ moduleId: 'CNR', inches: 24 }, { moduleId: '1NA', inches: 24 }])).toBe('Seat size 24" (60 cm)');
    expect(seatLabelOf([{ moduleId: 'CNR', inches: 24 }, { moduleId: 'L(RHF)', inches: 28 }])).toBe('Seat size 24" / 28"');
  });

  it('lists one table row per seat size of each sofa, with its modules', () => {
    const rows = seatSizeRows([
      { soNo: 'HC-SO-2612-080', seats: [{ moduleId: '1A(LHF)', inches: 24 }, { moduleId: 'CNR', inches: 24 }, { moduleId: 'L(RHF)', inches: 28 }] },
      { soNo: 'HC-SO-2612-081', seats: [{ moduleId: '3S', inches: null }] },
    ]);
    expect(rows).toEqual([
      { modules: '1A(LHF) + CNR', soNo: 'HC-SO-2612-080', inches: 24, cm: 60 },
      { modules: 'L(RHF)', soNo: 'HC-SO-2612-080', inches: 28, cm: 70 },
    ]);
  });
});
