import { inPhoneApp } from "../lib/nativeSession";
import type { AuthUser } from "../types";

/**
 * A driver's or helper's work (the delivery run, Punch In / Out) exists only in
 * the phone layout. Inside the phone app they keep it at any width, so a wide or
 * sideways tablet does not switch them to the computer pages. A browser is not
 * affected. Who counts is the server's position policy row.
 */
export function phoneOnlyInApp(user: Pick<AuthUser, "position_policy"> | null): boolean {
  return inPhoneApp() && Boolean(user?.position_policy?.is_fleet);
}
