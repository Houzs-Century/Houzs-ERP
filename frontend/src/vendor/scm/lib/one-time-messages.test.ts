import { expect, test } from 'vitest';
import { oneTimeHint, oneTimeMessages } from './one-time-messages';

const kinds = (postageOn: boolean) => oneTimeMessages(postageOn).map(([kind]) => kind);

test('Postage Confirm stays in the menu while postage by SPX is off, and moves to Postage Planning when on', () => {
  expect(kinds(false)).toContain('postage');
  expect(kinds(true)).toEqual(kinds(false).filter((k) => k !== 'postage'));
  expect([true, false].map((on) => oneTimeHint(on).includes('postage'))).toEqual([false, true]);
});
