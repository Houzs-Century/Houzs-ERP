import { useRef, type Dispatch, type SetStateAction } from 'react';
import { useIdentityPreference } from '../../../hooks/useIdentityPreference';
import {
  UNTICK_AFTER_DEFAULT,
  UNTICK_AFTER_PREF_KEY,
  untickAfterPreference,
  untickSaved,
  type UntickAction,
  type UntickAfterPrefs,
} from './dp-untick-after';

/** The user's Untick after switches plus the board callback that applies them to one page's ticks. */
export function useUntickAfter(setSelected: Dispatch<SetStateAction<Set<string>>>): {
  prefs: UntickAfterPrefs;
  setPrefs: (next: UntickAfterPrefs) => void;
  onRowsSaved: (action: UntickAction, rowKeys: string[]) => void;
} {
  const [prefs, setPrefs] = useIdentityPreference(UNTICK_AFTER_PREF_KEY, UNTICK_AFTER_DEFAULT, untickAfterPreference);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const onRowsSaved = (action: UntickAction, rowKeys: string[]) =>
    setSelected((p) => untickSaved(p, prefsRef.current, action, rowKeys));
  return { prefs, setPrefs, onRowsSaved };
}
