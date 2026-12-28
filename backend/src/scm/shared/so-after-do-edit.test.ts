import { describe, expect, test } from 'vitest';
import {
  afterDoBlockedCols, afterDoHeaderRefusal, afterDoLineAllowed, doHeaderPatchFromSo, pickAfterDoTarget, soDoAddress2, soDoAddress2Unasked,
  type AfterDoTarget,
} from './so-after-do-edit';
import { fitSoAddress, soTownLines } from '../../services/autocount-address-fit';

const open = (id: string): AfterDoTarget => ({ id, do_number: `DO-${id}`, status: 'LOADED', locked: false });
const invoiced = (id: string): AfterDoTarget => ({ ...open(id), locked: true });

describe('which DO a new charge line goes on', () => {
  test('one open DO is picked by itself', () => {
    expect(pickAfterDoTarget([open('a'), invoiced('b')], null)).toEqual({ ok: true, target: open('a') });
  });

  test('several open DOs need a pick, and the refusal lists them', () => {
    const r = pickAfterDoTarget([open('a'), open('b')], null);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.refusal.error).toBe('after_do_pick_do');
    expect(!r.ok && r.refusal.dos).toEqual([{ id: 'a', do_number: 'DO-a' }, { id: 'b', do_number: 'DO-b' }]);
  });

  test('a picked DO with an invoice or return is refused by number', () => {
    const r = pickAfterDoTarget([open('a'), invoiced('b')], 'b');
    expect(!r.ok && r.refusal).toMatchObject({ error: 'after_do_target_locked', doNumbers: ['DO-b'] });
  });

  test('a DO that is not this order\'s is not a target', () => {
    expect(pickAfterDoTarget([open('a')], 'zzz')).toMatchObject({ ok: false, refusal: { error: 'after_do_no_do' } });
  });

  test('every DO locked: refused, naming them', () => {
    expect(pickAfterDoTarget([invoiced('a')], null)).toMatchObject({ ok: false, refusal: { error: 'after_do_target_locked' } });
  });
});

describe('the customer details', () => {
  test('State, branding and ref stay locked; the contact block does not', () => {
    expect(afterDoBlockedCols(['phone', 'address1', 'postcode', 'customer_state', 'branding', 'ref'])).toEqual(['customer_state', 'branding', 'ref']);
  });

  test('the DO patch carries only what changed, address3/4 folded into address2 like the DO create', () => {
    const so = { phone: '+60123456789', address1: '1 Jalan', address2: null, address3: 'Taman A', address4: 'Blok B', email: 'x@y.z' };
    expect(doHeaderPatchFromSo(so, ['phone', 'address3'], { ...so, address3: null }, false)).toEqual({ phone: '+60123456789', address2: 'Taman A, Blok B' });
  });

  test('a filled address2 keeps lines 3 and 4, except one that only repeats the town', () => {
    const so = { address2: 'Taman Setia', address3: 'JLN 2/149', address4: 'Selangor', city: 'Puchong', postcode: '47100', customer_state: 'Selangor' };
    expect(doHeaderPatchFromSo(so, ['address2'], { ...so, address2: null }, false)).toEqual({ address2: 'Taman Setia, JLN 2/149' });
  });

  const OLD_TOWN = { address1: '1 Jalan A', address2: 'Taman B', address3: '51200 Kuala Lumpur', address4: 'KL', postcode: '81200', city: 'Johor Bahru', customer_state: 'Johor' };
  test('the DO takes the whole address staff confirmed; the repair scripts, which cannot ask, leave an old town out', () => {
    expect(soDoAddress2(OLD_TOWN)).toBe('Taman B, 51200 Kuala Lumpur, KL');
    expect(soDoAddress2Unasked(OLD_TOWN)).toBe('Taman B');
    expect(soDoAddress2Unasked({ ...OLD_TOWN, address2: null })).toBeNull();
    expect(soDoAddress2({ ...OLD_TOWN, address4: '81200 Johor Bahru' })).toBe('Taman B, 51200 Kuala Lumpur');
    expect(soDoAddress2({ ...OLD_TOWN, postcode: null })).toBe('Taman B, 51200 Kuala Lumpur, KL');
  });

  test('the DO and the Delivery Sheet agree on what an old town is', () => {
    expect(soTownLines(OLD_TOWN)).toEqual(['81200 Johor Bahru', 'Johor']);
  });

  test('a line 3 or 4 in Chinese reaches the DO; one of punctuation only does not', () => {
    const so = { address1: '12 Jalan 1', address2: null, address3: '八打灵再也花园', address4: '-', postcode: '46000', city: 'Petaling Jaya', customer_state: 'Selangor' };
    expect(soDoAddress2(so)).toBe('八打灵再也花园');
    expect(soDoAddress2({ ...so, address2: 'Taman A', address3: '后门进入' })).toBe('Taman A, 后门进入');
  });

  test('a street the 40-character save split before its last word is not cut', () => {
    const town = { postcode: '45000', city: 'Kuala Selangor', customer_state: 'Selangor' };
    const saved = fitSoAddress(['No 12, Lorong Haji Abdul Rahman', 'Kampung Bukit Belimbing, Batu 5, Jalan Kuala Selangor', null, null]);
    expect(saved.address3).toBe('Selangor');
    expect(soDoAddress2({ ...saved, ...town })).toBe('Bukit Belimbing, Batu 5, Jalan Kuala Selangor');
    expect(soDoAddress2({ ...town, address3: 'Jalan 5, Off Jalan', address4: 'Selangor' })).toBe('Jalan 5, Off Jalan Selangor');
    for (const address2 of ['Jalan Setia 5', 'Jalan Kuala Selangor', 'Jalan Selangor', 'Taman Jalan,']) {
      expect(soDoAddress2({ ...town, address2, address3: '45000 Kuala Selangor', address4: 'Selangor' })).toBe(address2);
    }
  });

  test('an estate or street name the save split before a town word is not cut', () => {
    const shahAlam = { postcode: '40170', city: 'Shah Alam', customer_state: 'Selangor' };
    const estate = fitSoAddress(['No 12-3, Jalan Setia Perdana BF U13/BF', 'Seksyen U13, Pusat Perdagangan, Setia Alam', null, null]);
    expect(estate.address3).toBe('Alam');
    expect(soDoAddress2({ ...estate, ...shahAlam })).toBe('Seksyen U13, Pusat Perdagangan, Setia Alam');
    expect(soDoAddress2({ ...shahAlam, address3: 'Jalan Setia Murni 1, Setia', address4: 'Alam' })).toBe('Jalan Setia Murni 1, Setia Alam');
    expect(soDoAddress2({ postcode: '43500', city: 'Semenyih', customer_state: 'Selangor', address2: 'Jalan Tasik 12/3, Blok C, Taman Tasik', address3: 'Semenyih' }))
      .toBe('Jalan Tasik 12/3, Blok C, Taman Tasik Semenyih');
    for (const tail of [['40170 Shah Alam', 'Selangor'], ['Shah Alam', 'Selangor'], ['Shah Alam, Selangor', null]]) {
      expect(soDoAddress2({ ...shahAlam, address2: 'Taman Setia', address3: tail[0], address4: tail[1] })).toBe('Taman Setia');
    }
    expect(soDoAddress2({ ...shahAlam, address2: 'Seksyen U13, Pusat Perdagangan, Blok C', address3: '40170 Shah Alam', address4: 'Selangor' }))
      .toBe('Seksyen U13, Pusat Perdagangan, Blok C');
  });

  test('an old six-digit postcode is an old town on a Singapore order', () => {
    const so = { address1: 'Blk 12', address2: '#05-12', address3: 'Singapore 123456', postcode: '569933', customer_state: 'Singapore' };
    expect(soDoAddress2Unasked(so)).toBe('#05-12');
    expect(soTownLines(so)[0]).toBe('569933');
  });

  test('a Singapore order that names its own six-digit postcode is not an old town', () => {
    const so = { address1: 'Blk 10234 Ang Mo Kio Ave 3', address2: null, address3: '#05-12', address4: 'Singapore 569933', postcode: '569933' };
    expect(soDoAddress2(so)).toBe('#05-12, Singapore 569933');
    expect(soTownLines(so)).toEqual(['#05-12', 'Singapore 569933']);
    expect(soDoAddress2Unasked({ ...so, address4: '51200 Kuala Lumpur' })).toBeNull();
  });

  test('a new postcode carries address2 only when the joined line changes', () => {
    const before = { ...OLD_TOWN, address3: 'JLN 9, 51200 KL', address4: null, postcode: '51200' };
    expect(doHeaderPatchFromSo({ ...before, postcode: '81200' }, ['postcode'], before, false)).toEqual({ postcode: '81200' });
    const plain = { ...before, address3: null };
    expect(doHeaderPatchFromSo({ ...plain, postcode: '81200' }, ['postcode'], plain, false)).toEqual({ postcode: '81200' });
    expect(doHeaderPatchFromSo({ ...plain, address3: 'JLN 7' }, ['address3'], plain, false)).toEqual({ address2: 'Taman B, JLN 7' });
  });

  test('a column the DO has no copy of saves on the SO only', () => {
    expect(doHeaderPatchFromSo({ ship_to_address: 'x', customer_id: 'c' }, ['ship_to_address', 'customer_id'], {}, false)).toEqual({});
  });

  test('copying is refused while any DO is invoiced or returned, or the order is invoiced without a DO', () => {
    expect(afterDoHeaderRefusal([open('a')], false)).toBeNull();
    expect(afterDoHeaderRefusal([open('a'), invoiced('b')], false)?.error).toBe('after_do_target_locked');
    expect(afterDoHeaderRefusal([open('a')], true)?.error).toBe('after_do_invoiced');
  });
});

test('only a charge (SERVICE) line is reopened', () => {
  expect(afterDoLineAllowed({ itemCode: 'SVC-STORAGE' })).toBe(true);
  expect(afterDoLineAllowed({ itemCode: 'MISC-01', category: 'SERVICE' })).toBe(true);
  expect(afterDoLineAllowed({ itemCode: 'BF-QUEEN', itemGroup: 'bedframe' })).toBe(false);
});
