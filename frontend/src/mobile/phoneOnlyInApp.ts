import { inPhoneApp } from "../lib/nativeSession";
import type { AuthUser } from "../types";

const FLEET_TITLES = new Set(["driver", "helper", "outsource transporter"]);

/**
 * A driver's or helper's work (the delivery run, Punch In / Out) exists only in
 * the phone layout. Inside the phone app they keep it at any width, so a wide or
 * sideways tablet does not switch them to the computer pages. A browser is not
 * affected. Mirrors isFleetPosition on the server: the policy row wins.
 */
export function phoneOnlyInApp(user: Pick<AuthUser, "position_name" | "position_policy"> | null): boolean {
  if (!user || !inPhoneApp()) return false;
  if (user.position_policy) return Boolean(user.position_policy.is_fleet);
  return FLEET_TITLES.has((user.position_name ?? "").trim().toLowerCase());
}
