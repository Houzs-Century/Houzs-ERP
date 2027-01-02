import { chunkIn } from './paginate-all';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
type Sb = any;

type CrewEcho = {
  driver: string | null; helper: string | null; lorry: string | null;
  driver_1_name: string | null; driver_1_ic: string | null; driver_1_contact: string | null;
  driver_2_name: string | null; helper_1_name: string | null; helper_2_name: string | null;
  lorry_plate: string | null;
  helper_1_contact?: string | null; helper_2_contact?: string | null;
};
type RunRow = { trip_id: string | null; crew: CrewEcho | null; trip_no: string | null; trip_date: string | null };
type Trip = { id: string; trip_no: string | null; trip_date: string | null; status: string | null; driver_id: string | null; helper_1_id: string | null; helper_2_id: string | null; lorry_id: string | null };

export async function echoTripCrew(sb: Sb, rows: RunRow[]): Promise<void> {
  const tripIds = [...new Set(rows.map((r) => r.trip_id).filter((x): x is string => !!x))];
  if (!tripIds.length) return;
  const { data: trips, error } = await chunkIn<Trip>(tripIds, (batch, from, to) => sb.from('trips')
    .select('id, trip_no, trip_date, status, driver_id, helper_1_id, helper_2_id, lorry_id').in('id', batch).order('id').range(from, to));
  if (error) throw new Error(error.message);
  const ids = (k: 'driver_id' | 'helper_1_id' | 'helper_2_id' | 'lorry_id') => [...new Set(trips.map((t) => t[k]).filter((x): x is string => !!x))];
  const helperIds = [...new Set([...ids('helper_1_id'), ...ids('helper_2_id')])];
  const [dr, hr, lr] = await Promise.all([
    ids('driver_id').length ? sb.from('drivers').select('id, name, ic_number, phone').in('id', ids('driver_id')) : { data: [], error: null },
    helperIds.length ? sb.from('helpers').select('id, name').in('id', helperIds) : { data: [], error: null },
    ids('lorry_id').length ? sb.from('lorries').select('id, plate').in('id', ids('lorry_id')) : { data: [], error: null },
  ]);
  for (const r of [dr, hr, lr]) if (r.error) throw new Error(r.error.message);
  const drv = new Map(((dr.data ?? []) as Array<{ id: string; name: string | null; ic_number: string | null; phone: string | null }>).map((d) => [d.id, d]));
  const hlp = new Map(((hr.data ?? []) as Array<{ id: string; name: string | null }>).map((h) => [h.id, h.name]));
  const lry = new Map(((lr.data ?? []) as Array<{ id: string; plate: string | null }>).map((l) => [l.id, l.plate]));
  const byId = new Map(trips.map((t) => [t.id, t]));
  for (const r of rows) {
    const t = r.trip_id ? byId.get(r.trip_id) : undefined;
    if (!t || t.status === 'CANCELLED') continue;
    const d = t.driver_id ? drv.get(t.driver_id) : undefined;
    const h1 = t.helper_1_id ? hlp.get(t.helper_1_id) ?? null : null;
    const h2 = t.helper_2_id ? hlp.get(t.helper_2_id) ?? null : null;
    const plate = t.lorry_id ? lry.get(t.lorry_id) ?? null : null;
    r.trip_no = t.trip_no;
    r.trip_date = t.trip_date ? String(t.trip_date).slice(0, 10) : null;
    r.crew = {
      driver: d?.name ?? null, helper: h1, lorry: plate,
      driver_1_name: d?.name ?? null, driver_1_ic: d?.ic_number ?? null, driver_1_contact: d?.phone ?? null,
      driver_2_name: null, helper_1_name: h1, helper_2_name: h2, lorry_plate: plate,
    };
  }
}

/* A service-case (ASSR) leg rides a trip through a trip_stop keyed by
   (assr_case_id, stop_type), not a trip_id on the row — so resolve the stop
   first, then echo its trip's crew (driver, lorry and, owner 2026-10-29, the
   helpers) onto the board's Driver / Lorry / Helper cells, on every load, not
   just optimistically. The driver's IC / contact ride along too: the Driver
   Info WhatsApp prints them, and a leg without a contact cannot send it.
   Best-effort: the caller wraps it so a failure leaves the rows date-only. */
type AssrCrewRow = { assr_id: number | null; so_doc_no?: string | null; job_kind: string | null; crew: CrewEcho | null; trip_no: string | null; trip_date: string | null };
/* The occurrence key: occurrence #1 rides the case columns (no leg row), #2+ each
   own an assr_case_legs row. A stop's assr_leg_id is null for #1, the leg id for #2+,
   so (assr_case_id, stop_type, leg id|base) keeps each trip echoing onto its own board
   row — without it a 2nd pickup would show the 1st pickup's crew (owner 2026-12-08).
   `legIdByKey` maps a board row key (so_doc_no) to its extra-leg id so the row side
   keys the same way, without the id leaking onto the board JSON. */
const occKey = (caseId: number | string, stopType: string, legId: number | null | undefined) =>
  `${caseId}#${stopType}#${legId ?? 'base'}`;
export async function echoAssrCrew(sb: Sb, rows: AssrCrewRow[], legIdByKey?: Map<string, number | null>): Promise<void> {
  const caseIds = [...new Set(rows.map((o) => o.assr_id).filter((x): x is number => x != null))];
  if (!caseIds.length) return;
  const { data: stops, error: stopsErr } = await chunkIn<{ assr_case_id: number; stop_type: string; trip_id: string; assr_leg_id: number | null }, number>(caseIds,
    (batch, from, to) => sb.from('trip_stops').select('assr_case_id, stop_type, trip_id, assr_leg_id').in('assr_case_id', batch).order('assr_case_id').order('id').range(from, to));
  if (stopsErr) throw new Error(stopsErr.message);
  if (!stops.length) return;
  const tripIds = [...new Set(stops.map((s) => s.trip_id).filter(Boolean))];
  const { data: trips, error: tripsErr } = await chunkIn<Trip>(tripIds, (batch, from, to) => sb.from('trips')
    .select('id, trip_no, trip_date, status, driver_id, helper_1_id, helper_2_id, lorry_id').in('id', batch).order('id').range(from, to));
  if (tripsErr) throw new Error(tripsErr.message);
  const ids = (k: 'driver_id' | 'helper_1_id' | 'helper_2_id' | 'lorry_id') => [...new Set(trips.map((t) => t[k]).filter((x): x is string => !!x))];
  const helperIds = [...new Set([...ids('helper_1_id'), ...ids('helper_2_id')])];
  const [dr, hr, lr] = await Promise.all([
    ids('driver_id').length ? sb.from('drivers').select('id, name, ic_number, phone').in('id', ids('driver_id')) : { data: [], error: null },
    helperIds.length ? sb.from('helpers').select('id, name, contact').in('id', helperIds) : { data: [], error: null },
    ids('lorry_id').length ? sb.from('lorries').select('id, plate').in('id', ids('lorry_id')) : { data: [], error: null },
  ]);
  const drv = new Map(((dr.data ?? []) as Array<{ id: string; name: string | null; ic_number: string | null; phone: string | null }>).map((d) => [d.id, d]));
  const helperRows = (hr.data ?? []) as Array<{ id: string; name: string | null; contact?: string | null }>;
  const hlp = new Map(helperRows.map((h) => [h.id, h.name]));
  const hlpContact = new Map(helperRows.map((h) => [h.id, h.contact ?? null]));
  const lry = new Map(((lr.data ?? []) as Array<{ id: string; plate: string | null }>).map((l) => [l.id, l.plate]));
  const tripByKey = new Map<string, Trip>();
  for (const s of stops) { const t = trips.find((x) => String(x.id) === String(s.trip_id)); if (t) tripByKey.set(occKey(s.assr_case_id, s.stop_type, s.assr_leg_id), t); }
  for (const o of rows) {
    const st = o.job_kind === 'customer_pickup' ? 'PICKUP' : o.job_kind === 'inspection' ? 'INSPECTION' : 'DELIVERY';
    const legId = o.so_doc_no ? legIdByKey?.get(o.so_doc_no) ?? null : null;
    const t = o.assr_id != null ? tripByKey.get(occKey(o.assr_id, st, legId)) : undefined;
    if (!t || t.status === 'CANCELLED') continue;
    o.trip_no = t.trip_no;
    o.trip_date = t.trip_date ? String(t.trip_date).slice(0, 10) : null;
    const d = t.driver_id ? drv.get(t.driver_id) : undefined;
    const driver = d?.name ?? null;
    const h1 = t.helper_1_id ? hlp.get(t.helper_1_id) ?? null : null;
    const h2 = t.helper_2_id ? hlp.get(t.helper_2_id) ?? null : null;
    const plate = t.lorry_id ? lry.get(t.lorry_id) ?? null : null;
    if (driver || plate || h1 || h2) {
      o.crew = {
        driver, helper: null, lorry: plate,
        driver_1_name: driver, driver_1_ic: d?.ic_number ?? null, driver_1_contact: d?.phone ?? null,
        driver_2_name: null, helper_1_name: h1, helper_2_name: h2, lorry_plate: plate,
        helper_1_contact: t.helper_1_id ? hlpContact.get(t.helper_1_id) ?? null : null,
        helper_2_contact: t.helper_2_id ? hlpContact.get(t.helper_2_id) ?? null : null,
      };
    }
  }
}
