import { describe, expect, test } from 'vitest';
import { dpContact } from './dp-contact';

describe('dpContact', () => {
  test.each([
    ['+60 12-345 6789', '+60123456789'],
    ['0123456789', '+60123456789'],
    ['60123456789', '+60123456789'],
    ['012-345 6789', '+60123456789'],
    ['+65 9123 4567', '+6591234567'],
  ])('a phone typed as the contact person (%s) is the phone', (typed, phone) => {
    expect(dpContact({ contact_name: typed, contact_phone: null })).toEqual({ contact_name: null, contact_phone: phone });
    expect(dpContact({ contact_name: typed, contact_phone: '  ' })).toEqual({ contact_name: null, contact_phone: phone });
  });

  test.each(['Rahman', 'HC12345', 'Unit 12345678', '12345', 'Rahman 0123456789'])('%s stays the contact person', (name) => {
    expect(dpContact({ contact_name: name, contact_phone: null })).toEqual({ contact_name: name, contact_phone: null });
  });

  test('a filled Phone is never replaced', () => {
    expect(dpContact({ contact_name: '0129998888', contact_phone: '+60123456789' }))
      .toEqual({ contact_name: '0129998888', contact_phone: '+60123456789' });
    expect(dpContact({})).toEqual({ contact_name: null, contact_phone: null });
  });
});
