import { LEAVE_STATUSES, leaveTypeLabel } from "../../vendor/shared/hr-attendance";
import type { AttendanceTransaction } from "./hrApi";

export type TransactionShow = "all" | "late" | "early" | "noout" | "norecord";
export const SHOW_OPTIONS: ReadonlyArray<{ key: TransactionShow; label: string }> = [
  { key: "all", label: "All" },
  { key: "late", label: "Late" },
  { key: "early", label: "Early out" },
  { key: "noout", label: "No clock-out" },
  { key: "norecord", label: "No record" },
];

export const parseShow = (raw: string | null): TransactionShow => SHOW_OPTIONS.find((o) => o.key === raw)?.key ?? "all";

export const minutesLabel = (min: number): string => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`);
export const lateLabel = (min: number): string => `Late ${minutesLabel(min)}`;

export type TransactionStatus = { label: string; tone: "ok" | "warn" | "bad" | "info" | "muted" };

/** What the day reads as in the Status column. */
export function transactionStatus(r: AttendanceTransaction): TransactionStatus {
  const d = r.day;
  if (!d) {
    if (r.holiday) return { label: "Holiday", tone: "muted" };
    if (r.restDay) return { label: "Sunday", tone: "muted" };
    return { label: "No record", tone: "bad" };
  }
  if (d.status === "ABSENT") return { label: "Absent", tone: "bad" };
  if (d.status === "REST_DAY") return { label: "Rest day", tone: "muted" };
  if ((LEAVE_STATUSES as readonly string[]).includes(d.status)) return { label: leaveTypeLabel(d.status), tone: "info" };
  if (d.forgotOut) return { label: "No clock-out", tone: "bad" };
  if (d.lateMin > 0) return { label: "Late", tone: "warn" };
  if (r.earlyOutMin > 0) return { label: "Early out", tone: "warn" };
  if (d.open) return { label: "On shift", tone: "info" };
  return { label: d.status === "HALF_DAY" ? "Half day" : "Present", tone: "ok" };
}

const isLate = (r: AttendanceTransaction): boolean => (r.day?.lateMin ?? 0) > 0;
const isNoRecord = (r: AttendanceTransaction): boolean => !r.day && !r.holiday && !r.restDay;

export function matchesShow(r: AttendanceTransaction, show: TransactionShow): boolean {
  switch (show) {
    case "late": return isLate(r);
    case "early": return r.earlyOutMin > 0;
    case "noout": return r.day?.forgotOut === true;
    case "norecord": return isNoRecord(r);
    case "all": return true;
  }
}

export function summarise(rows: ReadonlyArray<AttendanceTransaction>) {
  const late = rows.filter(isLate);
  const early = rows.filter((r) => r.earlyOutMin > 0);
  return {
    punched: rows.filter((r) => r.day?.in).length,
    lateDays: late.length,
    lateMin: late.reduce((s, r) => s + (r.day?.lateMin ?? 0), 0),
    latePeople: new Set(late.map((r) => r.employeeId)).size,
    earlyDays: early.length,
    earlyMin: early.reduce((s, r) => s + r.earlyOutMin, 0),
    noOut: rows.filter((r) => r.day?.forgotOut).length,
    noRecord: rows.filter(isNoRecord).length,
  };
}
