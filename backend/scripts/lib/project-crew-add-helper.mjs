// ---------------------------------------------------------------------------
// project-crew-add-helper.mjs — add one named helper to ONE lorry leg of a
// project phase's crew JSON (projects.setup_crew / dismantle_crew).
//
// NO SHEBANG, ON PURPOSE: a test imports this (CLAUDE.md, "Anything a TEST
// imports lives in backend/scripts/lib/"). Everything here is PURE — JSON text
// in, a new JSON string or a refusal out. No filesystem, no database, no
// process.exit. The runner does the I/O and owns the verdict.
//
// WHY A LEG, NOT THE WHOLE PHASE. `projectLegRows` in routes/lib/hr-trip-store.ts
// reads the per-lorry `lorry_crew[]` arm and pays one row per lorry; a helper
// only earns the phase's outstation when their name sits on the specific leg
// that ran. So the edit is pinned to one leg by plate AND departure time, and
// refuses anything that is not exactly the crew the caller expected to find —
// a plan written against a stale read must not write.
// ---------------------------------------------------------------------------

/** Compare two crew names the way matching does: unicode-normalised, spaces
 *  collapsed, upper-cased. The trip sheet and the master spell people
 *  differently, so an exact-string compare is the wrong test. */
export const normName = (s) => String(s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();

/** The crew object, or null for anything that is not the expected shape. */
export function parseCrew(json) {
  if (typeof json !== 'string' || !json.trim()) return null;
  let o;
  try { o = JSON.parse(json); } catch { return null; }
  return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
}

/** The trimmed, non-empty names in a drivers[]/helpers[] array. */
export function crewNames(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map((p) => (p && typeof p === 'object' && typeof p.name === 'string' ? p.name.trim() : ''))
    .filter(Boolean);
}

const sameSet = (a, b) =>
  a.length === b.length && a.map(normName).sort().join('|') === b.map(normName).sort().join('|');

/**
 * Add `helper` ({name, phone}) to the lorry leg identified by `plate` + `at`
 * inside `crewJson`, but only when that leg's current crew is exactly
 * `expectDrivers` / `expectHelpers`.
 *
 * @returns one of
 *   { status: 'refuse', why }                       — do not write
 *   { status: 'done', why }                         — helper already there (re-run inert)
 *   { status: 'ok', json, before, after, topAdded } — `json` is the new crew string
 */
export function addHelperToLeg(crewJson, { plate, at, expectDrivers = [], expectHelpers = [], helper }) {
  if (!helper || !String(helper.name ?? '').trim()) return { status: 'refuse', why: 'no helper name given' };
  const o = parseCrew(crewJson);
  if (!o) return { status: 'refuse', why: 'crew JSON is missing or not an object' };
  if (!Array.isArray(o.lorry_crew)) return { status: 'refuse', why: 'crew has no lorry_crew array (unexpected shape)' };

  const matches = o.lorry_crew.filter(
    (l) => l && typeof l === 'object' && String(l.plate ?? '').trim() === plate && String(l.at ?? '').trim() === at,
  );
  if (matches.length === 0) return { status: 'refuse', why: `no ${plate} leg at ${at} in this phase` };
  if (matches.length > 1) return { status: 'refuse', why: `${matches.length} ${plate} legs at ${at} — ambiguous` };
  const leg = matches[0];
  if (!Array.isArray(leg.helpers)) leg.helpers = [];

  const haveDrivers = crewNames(leg.drivers);
  const haveHelpers = crewNames(leg.helpers);

  // Already there: a second run must not duplicate the row.
  if (haveHelpers.some((n) => normName(n) === normName(helper.name))) {
    return { status: 'done', why: `${helper.name} is already on the ${plate} ${at} leg` };
  }
  // The leg must be exactly the crew the plan was written against.
  if (!sameSet(haveDrivers, expectDrivers)) {
    return { status: 'refuse', why: `${plate} ${at} drivers are [${haveDrivers.join(', ')}], expected [${expectDrivers.join(', ')}]` };
  }
  if (!sameSet(haveHelpers, expectHelpers)) {
    return { status: 'refuse', why: `${plate} ${at} helpers are [${haveHelpers.join(', ')}], expected [${expectHelpers.join(', ')}]` };
  }

  const entry = { name: String(helper.name).trim(), phone: String(helper.phone ?? '') };
  leg.helpers.push(entry);

  // Keep the flattened top-level helpers[] in step with how the Projects UI
  // stores crew, so the board reads the same person either way.
  let topAdded = false;
  if (Array.isArray(o.helpers) && !crewNames(o.helpers).some((n) => normName(n) === normName(entry.name))) {
    o.helpers.push({ name: entry.name, phone: entry.phone });
    topAdded = true;
  }

  return {
    status: 'ok',
    json: JSON.stringify(o),
    before: { drivers: haveDrivers, helpers: haveHelpers },
    after: { drivers: crewNames(leg.drivers), helpers: crewNames(leg.helpers) },
    topAdded,
  };
}
