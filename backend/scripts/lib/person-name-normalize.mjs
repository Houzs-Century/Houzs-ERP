// ---------------------------------------------------------------------------
// person-name-normalize.mjs — the pure rules behind normalize-fleet-crew-names.mjs.
// Owner 2026-11-29: "让司机名字normalize成正规文本" — the fleet roster mixes
// SHOUTING all-caps names (ABD KHALID BIN TA ARIF, SHOHAG) with normal ones
// (Edward Thomas, Vel Murugan); tidy the all-caps ones to proper case so the
// Setup/Dismantle crew pickers and the printed names read consistently.
//
// NO SHEBANG, ON PURPOSE: a node:test file and the runner both import this, and
// a `#!` in an imported .mjs is a load-time SyntaxError on Windows (CLAUDE.md:
// "Modules imported by tests live in backend/scripts/lib/ with no shebang").
//
// Everything here is PURE: value in, value out. No DB, no process, no I/O.
//
// WHAT IT DELIBERATELY WILL NOT TOUCH:
//   · a name that already carries a lowercase letter — it was cased on purpose
//     ("PG WH Assistant", "Akbar Syafie"); re-casing it could only make it wrong;
//   · a name that contains a digit — those are plate-named outsource drivers
//     dispatched BY VEHICLE ("MCF 3084", "W 1591 T", owner 2026-11-29), and
//     "Mcf 3084" would be wrong.
// So only an ENTIRELY-uppercase, digit-free name is ever rewritten, and the
// rewrite is idempotent: run it on the result and nothing changes.
// ---------------------------------------------------------------------------

// Malay / Indian naming connectors that stay lowercase when they join a name
// (never when they lead it): "Abd Khalid bin Ta Arif", "Faslie anak Dennis".
const PARTICLES = new Set(["bin", "binti", "bt", "bte", "anak", "ak", "a/l", "a/p"]);

/** True when `s` has at least one Latin letter and not a single lowercase one. */
export function isAllCaps(s) {
  return typeof s === "string" && /[A-Z]/.test(s) && !/[a-z]/.test(s);
}

/** A plate or code, never a person — anything carrying a digit. */
export function looksLikeCode(s) {
  return typeof s === "string" && /\d/.test(s);
}

/** One word to proper case: first letter up, and the letter after `'` or `-`
 *  (so "o'brien" -> "O'Brien", "abd" -> "Abd"), everything else lowercased. */
export function capWord(w) {
  const lower = w.toLowerCase();
  let out = "";
  let atStart = true; // start of the word, or just past a `'`/`-` separator
  for (const ch of lower) {
    if (atStart && ch >= "a" && ch <= "z") {
      out += ch.toUpperCase();
      atStart = false;
    } else {
      out += ch;
      atStart = ch === "'" || ch === "-";
    }
  }
  return out;
}

/**
 * The proper-case form of a person's name, or the name UNCHANGED when the rules
 * above say it must not be touched. Collapses runs of whitespace only on a name
 * it actually rewrites; a left-alone name is returned byte-for-byte.
 */
export function properPersonName(raw) {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed === "") return raw;
  if (looksLikeCode(trimmed)) return raw; // plate / code
  if (!isAllCaps(trimmed)) return raw; // already cased on purpose
  const words = trimmed.split(" ");
  return words
    .map((w, i) => (i > 0 && PARTICLES.has(w.toLowerCase()) ? w.toLowerCase() : capWord(w)))
    .join(" ");
}

/** @returns {{ next: string, changed: boolean }} */
export function normalizeName(raw) {
  const next = properPersonName(raw);
  return { next, changed: next !== raw };
}
