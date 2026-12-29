import type { Payslip } from "./hrApi";

type Docked = Pick<Payslip, "absenceDeductionSen" | "shortHourDeductionSen" | "dayRateSen" | "shortHours">;

/** What absence and late / short hours took off the pay before gross. */
export const absenceLateSen = (s: Docked): number => s.absenceDeductionSen + s.shortHourDeductionSen;

/** Why, one line each: "5 days absent", "4.5 h short". Days come from the money, so a half-day absence counts as 0.5. */
export function absenceLateReasons(s: Docked): string[] {
  const out: string[] = [];
  if (s.absenceDeductionSen > 0 && s.dayRateSen > 0) {
    const days = Math.round((s.absenceDeductionSen / s.dayRateSen) * 2) / 2;
    out.push(`${days} ${days > 1 ? "days" : "day"} absent`);
  }
  if (s.shortHourDeductionSen > 0) out.push(`${Math.round(s.shortHours * 100) / 100} h short`);
  return out;
}
