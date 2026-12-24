import { describe, expect, test } from 'vitest';
import { addressCheck } from './address-check';

const PJ = { address1: '1 Jalan A', address2: 'Taman B', postcode: '46000', city: 'Petaling Jaya', customer_state: 'Selangor' };
const SA = { postcode: '40170', city: 'Shah Alam' };

describe('which addresses staff are asked about (owner 2026-12-24)', () => {
  test('Convert to DO: another postcode, a five-digit lot number too, but not when the order names its own', () => {
    expect(addressCheck({ ...PJ, address3: '43500 Semenyih' }, null, 'SO-1')).toMatchObject({ docNo: 'SO-1', postcodes: ['43500'], address: '1 Jalan A, Taman B, 43500 Semenyih' });
    expect(addressCheck({ ...PJ, address1: 'Lot 43000, Jalan Besar' }, null, null)?.postcodes).toEqual(['43000']);
    expect(addressCheck({ ...PJ, address3: '46000 Petaling Jaya', address4: '43500' }, null, null)).toBeNull();
    expect(addressCheck({ ...PJ, address3: 'Semenyih' }, null, null)).toBeNull();
    expect(addressCheck({ ...PJ, postcode: null, address3: '43500' }, null, null)).toBeNull();
  });

  test('edit after DO: the old city, wherever the address says it', () => {
    const old = (lines: object, before: object = PJ, now: object = SA) => addressCheck({ ...before, ...lines, ...now }, { ...before, ...lines }, null)?.oldCity ?? null;
    expect(old({ address3: 'Petaling Jaya' })).toBe('Petaling Jaya');
    expect(old({ address2: '8 Jalan PETALING', address3: 'JAYA' })).toBe('Petaling Jaya');
    expect(old({})).toBeNull();
    expect(old({ address3: 'Selangor' })).toBeNull();
    expect(old({ address3: 'Petaling Jaya' }, PJ, { city: 'petaling jaya' })).toBeNull();
  });

  test('a short form of the old city is found; a new city that holds the old name is not', () => {
    const bangi = { ...PJ, address3: 'Bangi', postcode: '43650', city: 'Bandar Baru Bangi' };
    expect(addressCheck({ ...bangi, ...SA }, bangi, null)?.oldCity).toBe('Bangi');
    const longer = { ...PJ, address3: 'Bandar Baru Bangi', postcode: '43600', city: 'Bangi' };
    expect(addressCheck({ ...longer, postcode: '43650', city: 'Bandar Baru Bangi' }, longer, null)).toBeNull();
  });

  test('an old city is found when its name holds the new one', () => {
    const tasek = { ...PJ, address2: 'Taman A, Tasek Gelugor', postcode: '13300', city: 'Tasek Gelugor', customer_state: 'Pulau Pinang' };
    expect(addressCheck({ ...tasek, postcode: '11700', city: 'Gelugor' }, tasek, null)?.oldCity).toBe('Tasek Gelugor');
  });

  test('an old city that is also the state is not an old town', () => {
    const kl = { ...PJ, address3: 'Kuala Lumpur', postcode: '50480', city: 'Kuala Lumpur', customer_state: 'Kuala Lumpur' };
    expect(addressCheck({ ...kl, postcode: '56000', city: 'Cheras' }, kl, null)).toBeNull();
  });
});
