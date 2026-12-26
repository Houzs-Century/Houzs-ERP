import { deviceApi } from "./api";
import { loadDeviceState, saveDeviceState } from "./deviceStore";
import type { BundleCashier, DeviceState } from "./types";

export async function refreshCashiers(state: DeviceState, stamp: string | null | undefined): Promise<DeviceState | null> {
  if (!stamp || stamp === state.bundle.cashiers_stamp) return null;
  const res = await deviceApi.cashiers<BundleCashier[]>(state.token);
  const latest = await loadDeviceState();
  if (!latest || latest.token !== state.token) return null;
  const next = { ...latest, bundle: { ...latest.bundle, cashiers: res.cashiers, cashiers_stamp: res.cashiers_stamp } };
  await saveDeviceState(next);
  return next;
}

/** A cashier taken off the list signs out once no bill is open. ERP accounts (negative ids) are not on the list. */
export const cashierLeft = (cashier: BundleCashier, listed: BundleCashier[]): boolean => cashier.id > 0 && !listed.some((c) => c.id === cashier.id);
