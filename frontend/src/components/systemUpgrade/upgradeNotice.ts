import { appSurfaceForPath } from "../../routing/appSurface";
import { readAuthToken } from "../../lib/authToken";
import { spoken } from "./upgradeWords";
import type { UpgradeAnswer } from "./upgradeState";

const SEEN = "houzs.maintenanceSeen";
const HOUR_MS = 60 * 60_000;

export type UpgradeNotice = { kind: "planned" | "cancelled"; key: string; startsAt: number; endsAt: number | null };
type Seen = { key: string; at: number };
let hiddenHere: Seen | null = null;

function lastSeen(): Seen | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN) ?? "null") as Partial<Seen> | null;
    return typeof raw?.key === "string" && typeof raw.at === "number" ? { key: raw.key, at: raw.at } : hiddenHere;
  } catch {
    return hiddenHere;
  }
}

/** OK was pressed. A new time is a new key, so it shows again. */
export function noticeSeen(notice: UpgradeNotice, now: number): void {
  try {
    localStorage.setItem(SEEN, JSON.stringify({ key: notice.key, at: now } satisfies Seen));
  } catch {
    hiddenHere = { key: notice.key, at: now };
  }
}

function hidden(notice: UpgradeNotice, now: number): boolean {
  const seen = lastSeen();
  if (seen?.key !== notice.key) return false;
  if (notice.kind === "cancelled") return true;
  const hourBefore = notice.startsAt - HOUR_MS;
  return spoken(seen.at).day === spoken(now).day && !(now >= hourBefore && seen.at < hourBefore);
}

/** The line about a planned or cancelled closing: only for someone signed in, never on a customer's link or a sign-in page. */
export function upgradeNotice(answer: UpgradeAnswer | undefined, now: number): UpgradeNotice | null {
  if (answer?.state !== "open" || readAuthToken() === "" || appSurfaceForPath(window.location.pathname) !== "staff") return null;
  const said = answer.planned ?? answer.cancelled;
  if (!said || said.startsAt <= now) return null;
  const kind = answer.planned ? "planned" : "cancelled";
  const notice: UpgradeNotice = { kind, key: `${kind}:${said.startsAt}:${said.endsAt ?? ""}`, startsAt: said.startsAt, endsAt: said.endsAt };
  return hidden(notice, now) ? null : notice;
}
