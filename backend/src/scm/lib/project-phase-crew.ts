// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Hono ctx, as in delivery-planning-nonso-edit
type Ctx = any;

export type PhaseCrewPerson = { name: string; phone: string | null };
export type PhaseCrewLorry = { plate: string; at: string | null; drivers: PhaseCrewPerson[]; helpers: PhaseCrewPerson[] };
export type ProjectPhase = 'SETUP' | 'DISMANTLE';
export type PhaseCrewResult = { status: 200 | 400 | 404 | 409 | 500; body: Record<string, unknown> };

type Slot = { name: string; phone: string };
type LorryEntry = { plate: string; provider: string; at: string; drivers: Slot[]; helpers: Slot[] };

const plateKey = (p: string): string => p.replace(/\s+/g, '').toUpperCase();
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const slotsOf = (v: unknown): Slot[] =>
  (Array.isArray(v) ? (v as unknown[]) : [])
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
    .map((p) => ({ ...p, name: text(p.name), phone: text(p.phone) }));
const named = (a: Slot[]): Slot[] => a.filter((s) => s.name.trim());
const toSlots = (a: PhaseCrewPerson[]): Slot[] => a.map((p) => ({ name: p.name.trim(), phone: (p.phone ?? '').trim() }));

function lorryEntriesOf(o: Record<string, unknown>): LorryEntry[] {
  if (Array.isArray(o.lorry_crew) && o.lorry_crew.length) {
    return (o.lorry_crew as unknown[])
      .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object')
      .map((l) => ({ ...l, plate: text(l.plate), provider: text(l.provider), at: text(l.at), drivers: slotsOf(l.drivers), helpers: slotsOf(l.helpers) }));
  }
  const drivers = slotsOf(o.drivers);
  const helpers = slotsOf(o.helpers);
  const plates = (Array.isArray(o.lorries) ? (o.lorries as unknown[]) : []).filter((x): x is string => typeof x === 'string' && !!x.trim());
  if (plates.length) {
    return plates.map((plate, i) => ({ plate, provider: '', at: '', drivers: i === 0 ? drivers : [], helpers: i === 0 ? helpers : [] }));
  }
  return drivers.length || helpers.length ? [{ plate: '', provider: '', at: '', drivers, helpers }] : [];
}

/** Put one lorry with its crew into a project's setup_crew / dismantle_crew
 *  JSON, in the shape the Projects crew editor saves. Every other lorry, the
 *  outsourced vehicles and both remarks are kept as they are. A crew entry that
 *  names people but no lorry yet takes the plate; otherwise a new lorry entry
 *  is added. A plate already on the job is refused, never duplicated. */
export function addLorryToPhaseCrew(
  json: string | null,
  add: PhaseCrewLorry,
): { ok: true; json: string } | { ok: false; reason: 'plate_exists' | 'unreadable' } {
  let parsed: unknown = {};
  if (json && json.trim()) {
    try { parsed = JSON.parse(json); } catch { return { ok: false, reason: 'unreadable' }; }
  }
  if (parsed == null) parsed = {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'unreadable' };
  const o = parsed as Record<string, unknown>;
  const entries = lorryEntriesOf(o);
  const key = plateKey(add.plate);
  if (entries.some((e) => plateKey(e.plate) === key)) return { ok: false, reason: 'plate_exists' };

  const drivers = toSlots(add.drivers);
  const helpers = toSlots(add.helpers);
  const blank = entries.find((e) => !e.plate.trim());
  if (blank) {
    blank.plate = add.plate.trim();
    blank.drivers = drivers;
    if (helpers.length) blank.helpers = helpers;
    if (!blank.at && add.at) blank.at = add.at;
  } else {
    entries.push({ plate: add.plate.trim(), provider: '', at: add.at ?? '', drivers, helpers });
  }

  return {
    ok: true,
    json: JSON.stringify({
      ...o,
      lorry_crew: entries,
      drivers: entries.flatMap((e) => named(e.drivers)),
      helpers: entries.flatMap((e) => named(e.helpers)),
      lorries: entries.map((e) => e.plate).filter((p) => p.trim()),
      outsourced: o.outsourced ?? { enabled: false, entries: [] },
      remark: text(o.remark),
      outsourced_remark: text(o.outsourced_remark),
    }),
  };
}

const COLS = {
  SETUP: { crew: 'setup_crew', at: 'setup_start_at' },
  DISMANTLE: { crew: 'dismantle_crew', at: 'dismantle_start_at' },
} as const;

/** Last Mile "Assign to lorry" on a project setup / dismantle (owner
 *  2026-12-11, replacing the 2026-10-21 read-only rule for this one action).
 *  The new lorry takes the phase's own start as its time, so the phase date the
 *  board reads does not move. `companySql` is the caller's company predicate
 *  (allowedCompaniesSql, as the board's project-remark write) and goes on the
 *  read and on the UPDATE. The UPDATE is also guarded on the crew it read, so a
 *  save from the Projects page in between is refused, not overwritten. */
export async function assignProjectPhaseLorry(
  c: Ctx, id: string, phase: ProjectPhase,
  add: { plate: string; drivers: PhaseCrewPerson[]; helpers: PhaseCrewPerson[] },
  companySql: string,
): Promise<PhaseCrewResult> {
  const projectId = Number(id);
  if (!Number.isInteger(projectId)) return { status: 400, body: { error: 'bad_id', reason: 'project id must be numeric' } };
  const col = COLS[phase];
  const scope = companySql;
  try {
    const row = (await c.env.DB.prepare(
      `SELECT ${col.crew} AS crew, ${col.at} AS start_at FROM projects WHERE id = ? AND archived_at IS NULL${scope}`,
    ).bind(projectId).first()) as { crew: string | null; start_at: string | null } | null;
    if (!row) return { status: 404, body: { error: 'not_found' } };
    if (!row.start_at) {
      return { status: 409, body: { error: 'no_date', reason: 'This job has no date on the project yet. Set its date on the project first.' } };
    }
    const next = addLorryToPhaseCrew(row.crew, { plate: add.plate, at: String(row.start_at), drivers: add.drivers, helpers: add.helpers });
    if (!next.ok) {
      return next.reason === 'plate_exists'
        ? { status: 409, body: { error: 'plate_exists', reason: `${add.plate} is already on this job.` } }
        : { status: 409, body: { error: 'crew_unreadable', reason: 'The crew saved on this project could not be read. Set the crew on the project.' } };
    }
    const res = await c.env.DB.prepare(
      `UPDATE projects SET ${col.crew} = ?, updated_at = datetime('now')
        WHERE id = ? AND archived_at IS NULL AND COALESCE(${col.crew}, '') = ?${scope}`,
    ).bind(next.json, projectId, row.crew ?? '').run();
    if (!res.meta.changes) {
      return { status: 409, body: { error: 'crew_changed', reason: 'The crew on this project was just changed by someone else. Refresh and try again.' } };
    }
  } catch (e) {
    return { status: 500, body: { error: 'update_failed', reason: String((e as Error).message).slice(0, 160) } };
  }
  return { status: 200, body: { ok: true, project: { id: projectId, phase, plate: add.plate } } };
}
