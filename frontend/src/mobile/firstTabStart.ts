import type { AuthUser } from "../types";
import { startCalendarEarly } from "./calendarMonth";
import { startOrdersCodeIfSeen, startOrdersEarly } from "./ordersStart";

/** The head start of the tab the phone app opens on. `named` answers once the server has said who this is. */
export async function startFirstTab(named: Promise<AuthUser | null>): Promise<void> {
  startOrdersCodeIfSeen();
  const user = await named;
  if (user) await (startOrdersEarly(user) ?? startCalendarEarly(user));
}
