import { describe, expect, it } from 'vitest';
import {
  UNTICK_ACTIONS,
  UNTICK_AFTER_DEFAULT,
  untickAfterPreference,
  untickSaved,
} from './dp-untick-after';

describe('untickAfterPreference', () => {
  it('starts every switch off', () => {
    expect(UNTICK_ACTIONS.every((a) => UNTICK_AFTER_DEFAULT[a] === false)).toBe(true);
  });

  it('keeps the switches a user turned on and treats the rest as off', () => {
    expect(untickAfterPreference({ colour: true, schedule: true })).toEqual({
      colour: true, clearColour: false, copyCrew: false, pasteCrew: false, schedule: true,
    });
  });

  it('drops unknown keys and non-boolean values', () => {
    expect(untickAfterPreference({ colour: 'yes', send: true })).toEqual(UNTICK_AFTER_DEFAULT);
  });

  it('rejects a stored value that is not an object', () => {
    expect(untickAfterPreference(true)).toBeUndefined();
    expect(untickAfterPreference(['colour'])).toBeUndefined();
    expect(untickAfterPreference(null)).toBeUndefined();
  });
});

describe('untickSaved', () => {
  const ticked = new Set(['so:A', 'so:B', 'so:C']);

  it('keeps every tick while the switch is off', () => {
    expect([...untickSaved(ticked, UNTICK_AFTER_DEFAULT, 'pasteCrew', ['so:A', 'so:B'])]).toEqual(['so:A', 'so:B', 'so:C']);
  });

  it('unticks only the rows that saved when the switch is on', () => {
    const prefs = { ...UNTICK_AFTER_DEFAULT, pasteCrew: true };
    expect([...untickSaved(ticked, prefs, 'pasteCrew', ['so:A', 'so:B'])]).toEqual(['so:C']);
  });

  it('reads only the switch of the action that ran', () => {
    const prefs = { ...UNTICK_AFTER_DEFAULT, colour: true };
    expect(untickSaved(ticked, prefs, 'schedule', ['so:A']).size).toBe(3);
  });

  it('never changes the set it was given', () => {
    untickSaved(ticked, { ...UNTICK_AFTER_DEFAULT, colour: true }, 'colour', ['so:A']);
    expect(ticked.size).toBe(3);
  });
});
