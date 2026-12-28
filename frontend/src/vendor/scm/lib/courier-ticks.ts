import { useState } from 'react';
import type { CourierTab, Parcel } from './courier-parcels';

const NOTHING: ReadonlyMap<string, Parcel> = new Map();

/**
 * The parcels staff ticked in a tab. They stay ticked while staff search or turn the page, and are forgotten in another tab.
 * A parcel on the screen counts as it is now, so one that can no longer be ticked drops out.
 */
export function useParcelTicks(tab: CourierTab, onScreen: readonly Parcel[], canTick: (p: Parcel) => boolean) {
  const [state, setState] = useState({ tab, ticked: NOTHING });
  const ticked = state.tab === tab ? state.ticked : NOTHING;
  const now = new Map(onScreen.map((p) => [p.doId, p]));
  const selected = [...ticked.values()].map((p) => now.get(p.doId) ?? p).filter(canTick);
  const ids = new Set(selected.map((p) => p.doId));
  const allTicked = (parcels: readonly Parcel[]) => {
    const can = parcels.filter(canTick);
    return can.length > 0 && can.every((p) => ids.has(p.doId));
  };
  return {
    selected,
    canTick,
    allTicked,
    toggle: (parcels: readonly Parcel[]) => {
      const next = new Map(selected.map((p) => [p.doId, p]));
      const off = allTicked(parcels);
      for (const p of parcels.filter(canTick)) if (off) next.delete(p.doId); else next.set(p.doId, p);
      setState({ tab, ticked: next });
    },
    clear: () => setState({ tab, ticked: NOTHING }),
  };
}
export type ParcelTicks = ReturnType<typeof useParcelTicks>;
