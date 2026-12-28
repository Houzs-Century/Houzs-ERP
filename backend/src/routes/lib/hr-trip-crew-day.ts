import { sql } from "drizzle-orm";
import type { getDb } from "../../db/client";
import { FORGOTTEN_OUT_ON_TRIP_HOURS, mytDate } from "../../scm/shared/hr-attendance";
import { tripCrewDays, tripPaySisterCompanies } from "./hr-trip-store";

type Db = ReturnType<typeof getDb>;

/** Says whether an employee was on a lorry trip on a work date. */
export type OnTrip = (workDate: string, employeeId: number) => boolean;

export const tripCrewKey = (workDate: string, employeeId: number): string => `${workDate}|${employeeId}`;

/** The crew of the trips an open punch can still belong to: Delivery Planning runs of
 *  our own lorries (this company's and its sisters') and stored Trip Pay rows, for the
 *  days inside the trip-crew clock-out window. A crew back late clocks out
 *  until FORGOTTEN_OUT_ON_TRIP_HOURS after the clock-in (owner 2026-12-17). */
export async function tripCrewOnOpenDays(db: Db, companyId: number, now: Date): Promise<OnTrip> {
  const first = mytDate(new Date(now.getTime() - FORGOTTEN_OUT_ON_TRIP_HOURS * 3600_000));
  const last = mytDate(now);
  const companyIds = [companyId, ...tripPaySisterCompanies(companyId)];
  const inCompanies = sql.join(
    companyIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const planned = db.execute<{ d: string; employee_id: number }>(sql`
    WITH seats AS (
      SELECT t.company_id, t.trip_date::text AS d, x.id
        FROM scm.trips t
        LEFT JOIN scm.trip_stops s ON s.trip_id = t.id AND s.company_id = t.company_id
        LEFT JOIN scm.delivery_order_crew cr ON cr.do_id = s.do_id
        CROSS JOIN LATERAL (VALUES (t.driver_id::text), (t.helper_1_id::text), (t.helper_2_id::text),
                                   (cr.driver_1_id::text), (cr.driver_2_id::text), (cr.helper_1_id::text), (cr.helper_2_id::text)) AS x(id)
       WHERE t.company_id IN (${inCompanies}) AND t.trip_date::text BETWEEN ${first} AND ${last}
         AND t.status::text <> 'CANCELLED' AND t.is_outsourced = false AND x.id IS NOT NULL),
    crew AS (
      SELECT company_id, id::text AS id, user_id FROM scm.drivers WHERE company_id IN (${inCompanies})
      UNION ALL
      SELECT company_id, id::text AS id, user_id FROM scm.helpers WHERE company_id IN (${inCompanies}))
    SELECT DISTINCT se.d, e.id AS employee_id
      FROM seats se
      JOIN crew c ON c.id = se.id AND c.company_id = se.company_id
      JOIN public.hr_employees e ON e.user_id = c.user_id AND e.company_id = ${companyId}`);
  const [runs, stored] = await Promise.all([planned, tripCrewDays(db, companyId, first, last)]);
  const keys = new Set([...runs.map((r) => tripCrewKey(r.d, Number(r.employee_id))), ...stored.flatMap((r) => r.crew.map((id) => tripCrewKey(r.tripDate, id)))]);
  return (workDate, employeeId) => keys.has(tripCrewKey(workDate, employeeId));
}
