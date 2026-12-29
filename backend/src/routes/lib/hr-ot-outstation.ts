import { and, eq, inArray } from "drizzle-orm";
import type { getDb } from "../../db/client";
import { hr_ot_claims } from "../../db/schema";
import { tripStateOf, type TripRates } from "../../scm/shared/hr-trip-pay";
import { tripCrewDays, tripRatesResolver, type TripCrewDay } from "./hr-trip-store";

type Db = ReturnType<typeof getDb>;

/** The employees whose trip rows of one day reach a state that pays the outstation
 *  allowance. Such a day earns no auto overtime (owner 2026-12-17). */
export function outstationCrew(rows: ReadonlyArray<Pick<TripCrewDay, "state" | "crew">>, rates: Pick<TripRates, "outstation">): Set<number> {
  const paid = new Set(rates.outstation.flatMap((g) => g.states));
  const out = new Set<number>();
  for (const r of rows) {
    if (!paid.has(tripStateOf(r.state))) continue;
    for (const id of r.crew) out.add(id);
  }
  return out;
}

export async function outstationEmployees(db: Db, companyId: number, workDate: string): Promise<Set<number>> {
  const [rows, ratesFor] = await Promise.all([tripCrewDays(db, companyId, workDate, workDate), tripRatesResolver(db, companyId)]);
  return outstationCrew(rows, ratesFor(workDate));
}

/** Trip rows land the night after the trip, so a claim raised at clock-out is
 *  withdrawn here once the day turns out to be outstation. Only pending auto claims. */
export async function dropOutstationAutoOt(db: Db, companyId: number, workDate: string): Promise<number> {
  const crew = [...(await outstationEmployees(db, companyId, workDate))];
  if (crew.length === 0) return 0;
  const gone = await db
    .delete(hr_ot_claims)
    .where(
      and(
        eq(hr_ot_claims.company_id, companyId),
        eq(hr_ot_claims.work_date, workDate),
        eq(hr_ot_claims.source, "AUTO"),
        eq(hr_ot_claims.status, "PENDING"),
        inArray(hr_ot_claims.employee_id, crew),
      ),
    )
    .returning({ id: hr_ot_claims.id });
  return gone.length;
}
