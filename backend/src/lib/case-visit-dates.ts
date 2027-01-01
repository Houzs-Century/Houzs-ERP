import { normSheetDate } from "./delivery-sheet-feed";

const COLUMN_OF_JOB: Partial<Record<string, "sched_inspection_date" | "sched_pickup_date" | "sched_delivery_date">> = {
  INSPECTION: "sched_inspection_date",
  PICKUP: "sched_pickup_date",
  SERVICE: "sched_delivery_date",
};

export const VISIT_DATES_MAX = 300;

/** One row of POST /api/assr-form-intake/delivery-dates: the day the Delivery sheet planned a service case's visit. */
export function readVisitDate(row: unknown) {
  const { assr_no, job, date } = (row ?? {}) as { assr_no?: unknown; job?: unknown; date?: unknown };
  const word = String(job ?? "").trim().toUpperCase();
  return { assrNo: String(assr_no ?? "").trim(), job: word, col: COLUMN_OF_JOB[word] ?? null, date: normSheetDate(date) };
}
