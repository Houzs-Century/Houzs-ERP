/* HR's own overtime figures (owner 2026-12-25): HR may correct a claim's window or
 * add one nobody reported. Pure rules, tested without a database. */
import { workClock } from "../../scm/shared/hr-attendance";
import { parseOtSegment } from "./hr-ot";

export type OtWindow = { startMin: number; endMin: number };
type DatedClaim = { work_date: string; start_min: number; end_min: number; status: string };

const MARK = " | HR: ";
const DAY_MIN = 1440;

export const otWindowLabel = (w: OtWindow): string => `${workClock(w.startMin)}-${workClock(w.endMin)}`;

/** The window and reason HR typed, or a sentence saying what is wrong. */
export function parseHrOt(body: Record<string, unknown>): (OtWindow & { reason: string }) | { problem: string } {
  const seg = parseOtSegment(typeof body.startHHMM === "string" ? body.startHHMM : "", typeof body.endHHMM === "string" ? body.endHHMM : "");
  if (!seg.ok) return { problem: seg.message };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  if (!reason) return { problem: "Give a reason for the change." };
  return { startMin: seg.startMin, endMin: seg.endMin, reason };
}

/** The claim's own note with HR's latest change behind it. The audit log keeps every change. */
export function hrOtNote(note: string, was: OtWindow | null, reason: string): string {
  const own = note.split(MARK)[0].slice(0, 150);
  return `${own}${MARK}${was ? `was ${otWindowLabel(was)}. ` : ""}${reason}`;
}

/** The live claim this window runs into, if any. A window can pass midnight, so the
 *  days either side count too. */
export function overlappingOt<T extends DatedClaim>(workDate: string, w: OtWindow, claims: ReadonlyArray<T>): T | undefined {
  const day = Date.parse(`${workDate}T00:00:00Z`);
  return claims.find((c) => {
    if (c.status === "REJECTED") return false;
    const shift = Math.round((Date.parse(`${c.work_date}T00:00:00Z`) - day) / 86_400_000) * DAY_MIN;
    return w.startMin < c.end_min + shift && c.start_min + shift < w.endMin;
  });
}
