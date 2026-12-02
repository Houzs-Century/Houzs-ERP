import type { PreferenceSanitizer } from '../../../hooks/useIdentityPreference';

/** The Delivery Planning actions a user may choose to untick after (owner 2026-12-01). Send, Sync to Connect and Transfer to DO always untick and are not listed. */
export const UNTICK_ACTIONS = ['colour', 'clearColour', 'copyCrew', 'pasteCrew', 'schedule'] as const;

export type UntickAction = (typeof UNTICK_ACTIONS)[number];

export type UntickAfterPrefs = Record<UntickAction, boolean>;

export const UNTICK_ACTION_LABEL: Record<UntickAction, string> = {
  colour: 'Colour mark',
  clearColour: 'Clear colour',
  copyCrew: 'Copy crew',
  pasteCrew: 'Paste crew',
  schedule: 'Schedule',
};

/** Every switch starts off, so nothing changes for a user who never opens the menu. */
export const UNTICK_AFTER_DEFAULT: UntickAfterPrefs = {
  colour: false,
  clearColour: false,
  copyCrew: false,
  pasteCrew: false,
  schedule: false,
};

export const UNTICK_AFTER_PREF_KEY = 'delivery-planning:untick-after';

/** Reads a stored choice back; an unknown or missing switch is off, anything that is not an object is rejected. */
export const untickAfterPreference: PreferenceSanitizer<UntickAfterPrefs> = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const out = { ...UNTICK_AFTER_DEFAULT };
  for (const action of UNTICK_ACTIONS) out[action] = raw[action] === true;
  return out;
};

/** The ticks left after `action` saved `savedKeys`: those rows are unticked only when the user turned that action's switch on. Rows that failed are never in `savedKeys`, so they stay ticked. */
export function untickSaved(
  selected: ReadonlySet<string>,
  prefs: UntickAfterPrefs,
  action: UntickAction,
  savedKeys: readonly string[],
): Set<string> {
  const next = new Set(selected);
  if (!prefs[action]) return next;
  for (const key of savedKeys) next.delete(key);
  return next;
}
