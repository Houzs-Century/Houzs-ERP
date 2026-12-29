import { otByMultiplier, type OtBand } from "../../vendor/shared/hr-payroll";

/** An overtime day as a payslip stores it. Slips stored before the breakdown existed have neither `paySen` nor `bands`. */
export type OtDayDetail = { date: string; hours: number; kind: string; paySen?: number; bands?: OtBand[] };

const hours = (h: number): string => `${Math.round(h * 100) / 100} h`;

export const multiplierLabel = (m: number): string => `x${Number.isInteger(m * 10) ? m.toFixed(1) : m}`;

/** Hours and pay at each multiplier, or null when the slip was stored without the breakdown. */
export function otMultiplierRows(days: readonly OtDayDetail[]): { label: string; paySen: number }[] | null {
  if (!days.every((d) => d.bands)) return null;
  return otByMultiplier(days.map((d) => ({ bands: d.bands ?? [] }))).map((b) => ({ label: `${multiplierLabel(b.multiplier)}, ${hours(b.hours)}`, paySen: b.paySen }));
}

/** "4 h x1.0 + 2 h x1.5", or the plain hours of an older slip. */
export const otDayHours = (d: OtDayDetail): string => (d.bands ?? []).map((b) => `${hours(b.hours)} ${multiplierLabel(b.multiplier)}`).join(" + ") || hours(d.hours);

export const otDayKind = (d: OtDayDetail): string => (d.kind === "SUNDAY" ? "Sunday" : d.kind === "HOLIDAY" ? "Public holiday" : "");
