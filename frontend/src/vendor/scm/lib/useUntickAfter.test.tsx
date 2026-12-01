import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { bindBrowserStorageIdentity, clearBrowserStorageIdentity } from '../../../lib/storageIdentity';
import { UNTICK_AFTER_DEFAULT } from './dp-untick-after';
import { useUntickAfter } from './useUntickAfter';

function usePage(initial: string[]) {
  const [selected, setSelected] = useState(new Set(initial));
  return { selected, ...useUntickAfter(setSelected) };
}

beforeEach(() => bindBrowserStorageIdentity(7));
afterEach(() => {
  cleanup();
  clearBrowserStorageIdentity();
  localStorage.clear();
});

describe('useUntickAfter', () => {
  test('with every switch off, saved rows keep their ticks', () => {
    const { result } = renderHook(() => usePage(['a', 'b']));
    expect(result.current.prefs).toEqual(UNTICK_AFTER_DEFAULT);
    act(() => result.current.onRowsSaved('colour', ['a']));
    expect([...result.current.selected]).toEqual(['a', 'b']);
  });

  test('a switched-on action unticks only the rows it saved', () => {
    const { result } = renderHook(() => usePage(['a', 'b']));
    act(() => result.current.setPrefs({ ...UNTICK_AFTER_DEFAULT, colour: true }));
    act(() => result.current.onRowsSaved('colour', ['a']));
    expect([...result.current.selected]).toEqual(['b']);
  });

  test('two pages read the same saved switches', () => {
    const first = renderHook(() => usePage([]));
    act(() => first.result.current.setPrefs({ ...UNTICK_AFTER_DEFAULT, pasteCrew: true }));
    const second = renderHook(() => usePage(['x']));
    expect(second.result.current.prefs.pasteCrew).toBe(true);
  });
});
