/**
 * Pure rules behind the column filter popover (owner design 2026-12-10): document
 * numbers found or ranged from short input, the date quick ranges, number ranges.
 * The grid, the chips and the server-paged lists read the same answers.
 */

export type DocParts = { pre: string; yymm: string; seq: string };

/** Upper-case letters and digits only, so dashes, spaces and case never matter. */
export const normDoc = (x: string): string => x.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** HC-SO-2612-005 -> HC-SO- / 2612 / 005; HC-SO-013255 -> HC-SO- / "" / 013255. */
export function docParts(doc: string): DocParts {
  const m = /^(.*?)(\d{4})-(\d{3,})$/.exec(doc);
  if (m) return { pre: m[1]!, yymm: m[2]!, seq: m[3]! };
  const o = /^(.*?)(\d{5,})$/.exec(doc);
  return o ? { pre: o[1]!, yymm: "", seq: o[2]! } : { pre: doc, yymm: "", seq: "" };
}

const DOC_NO = /^(?:[A-Z0-9]+-)+(?:\d{4}-\d{3,}|\d{5,})$/i;

/** A column whose cells are document numbers (HC-SO-2612-005, HC-DO-013255,
 *  2990-PO-2611-004): at least 4 in 5 of the non-blank cells look like one. */
export function looksLikeDocNoColumn(values: readonly string[]): boolean {
  const cells = values.map((v) => v.trim()).filter((v) => v !== "" && v !== "—" && v !== "-");
  if (cells.length === 0) return false;
  return cells.filter((v) => DOC_NO.test(v)).length * 5 >= cells.length * 4;
}

/** What short input fills in: the dated shape's prefix and month, and the prefix for serial numbers. */
export type DocBase = DocParts & { serialPre: string };

const segments = (pre: string): number => pre.split("-").filter(Boolean).length;

/**
 * The base short input fills in. A dated shape (HC-SO-2612-005) always wins over
 * serial ones, so a page of old AutoCount numbers (SO-000013) never turns
 * "2612-001" into SO-2612-001. Without a dated sample the most qualified serial
 * prefix (HC-SO- over SO-) stands in.
 */
export function docTemplate(values: readonly string[]): DocBase {
  const dated = new Map<string, { parts: DocParts; n: number }>();
  const serial = new Map<string, number>();
  for (const v of values) {
    if (!DOC_NO.test(v.trim())) continue;
    const parts = docParts(v.trim().toUpperCase());
    if (parts.yymm) {
      const hit = dated.get(parts.pre);
      if (hit) {
        hit.n += 1;
        if (parts.yymm > hit.parts.yymm) hit.parts = parts;
      } else dated.set(parts.pre, { parts, n: 1 });
    } else serial.set(parts.pre, (serial.get(parts.pre) ?? 0) + 1);
  }
  let best: { parts: DocParts; n: number } | null = null;
  for (const c of dated.values()) if (!best || c.n > best.n) best = c;
  let serialPre = "";
  let serialN = 0;
  for (const [pre, n] of serial) {
    if (!serialPre || segments(pre) > segments(serialPre) || (segments(pre) === segments(serialPre) && n > serialN)) {
      serialPre = pre;
      serialN = n;
    }
  }
  if (best) return { ...best.parts, serialPre: serialPre || best.parts.pre };
  return { pre: serialPre, yymm: "", seq: "", serialPre };
}

/** The raw strings stored under a column's key, so a column showing the AutoCount
 *  number (SO-000013) still teaches its own number shape (HC-SO-000013). */
export function rawCellStrings(rows: readonly unknown[], key: string): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const v = r && typeof r === "object" ? (r as Record<string, unknown>)[key] : undefined;
    if (typeof v === "string") out.push(v);
  }
  return out;
}

/**
 * The full number a short entry means against `base`: "2612-001" -> HC-SO-2612-001,
 * "030" -> the same month's 030, "2611" -> the first (or with `end`, the last) of
 * that month, "13255" -> HC-SO-013255. Letters typed first replace the document
 * kind: "DO 2612-001" -> HC-DO-2612-001, "2990-SO-2612-001" stays as typed.
 */
export function resolveDoc(input: string, base: DocBase, end: boolean): string {
  const raw = input.trim();
  const lastLetter = raw.search(/[A-Za-z][^A-Za-z]*$/);
  const head = lastLetter < 0 ? "" : raw.slice(0, lastLetter + 1);
  const digits = raw.slice(lastLetter + 1).match(/\d+/g) ?? [];
  if (digits.length === 0) return "";
  const lead = head.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  const datedPre = lead ? prefixFor(lead, base.pre) : base.pre;
  const serialPre = lead ? prefixFor(lead, base.serialPre) : base.serialPre;
  let yymm = base.yymm;
  let seq: string;
  if (digits.length >= 2) {
    yymm = digits[digits.length - 2]!.padStart(4, "0").slice(-4);
    seq = digits[digits.length - 1]!.padStart(3, "0");
  } else {
    const d = digits[0]!;
    if (d.length === 4) {
      yymm = d;
      seq = end ? "999" : "000";
    } else if (d.length <= 3) {
      seq = d.padStart(3, "0");
    } else {
      yymm = "";
      seq = d.padStart(6, "0");
    }
  }
  return yymm ? `${datedPre}${yymm}-${seq}` : `${serialPre}${seq}`;
}

function prefixFor(lead: string, basePre: string): string {
  if (lead.includes("-")) return `${lead}-`;
  const parts = basePre.split("-").filter(Boolean);
  if (parts.length <= 1) return `${lead}-`;
  return `${parts.slice(0, -1).join("-")}-${lead}-`;
}

/** Both ends of a Range entry, the To end read against the From end. */
export function docRange(from: string, to: string, base: DocBase): [string, string] {
  const a = resolveDoc(from, base, false);
  const b = resolveDoc(to, a ? { ...docParts(a), serialPre: base.serialPre } : base, true);
  return [a, b];
}

/** Find: the typed text, normalised, anywhere in the normalised number. */
export function docMatchesFind(value: string, query: string): boolean {
  const q = normDoc(query);
  return q === "" || normDoc(value).includes(q);
}

/** Range: same document kind and shape as the range, between its ends. */
export function docInRange(value: string, from: string, to: string): boolean {
  if (!from && !to) return true;
  const v = value.trim().toUpperCase();
  const ref = docParts(from || to);
  const p = docParts(v);
  if (p.pre !== ref.pre || Boolean(p.yymm) !== Boolean(ref.yymm)) return false;
  if (from && compareDoc(v, from) < 0) return false;
  if (to && compareDoc(v, to) > 0) return false;
  return true;
}

function compareDoc(a: string, b: string): number {
  const pa = docParts(a);
  const pb = docParts(b);
  if (pa.yymm !== pb.yymm) return pa.yymm < pb.yymm ? -1 : 1;
  const na = Number(pa.seq);
  const nb = Number(pb.seq);
  return na === nb ? 0 : na < nb ? -1 : 1;
}

/** "HC-SO-2612-001 to 030": the To end shortened to what differs. */
export function docRangeLabel(from: string, to: string): string {
  if (!from) return `... to ${to || "..."}`;
  if (!to) return `${from} to ...`;
  const pa = docParts(from);
  const pb = docParts(to);
  if (pa.pre === pb.pre && pa.yymm === pb.yymm && pa.yymm) return `${from} to ${pb.seq}`;
  return `${from} to ${to}`;
}

export type DatePresetKey =
  | "today" | "yesterday" | "tomorrow" | "thisWeek" | "thisMonth" | "lastMonth" | "last30" | "overdue";

export const DATE_PRESET_LIST: { key: DatePresetKey; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "thisWeek", label: "This week" },
  { key: "thisMonth", label: "This month" },
  { key: "lastMonth", label: "Last month" },
  { key: "last30", label: "Last 30 days" },
  { key: "overdue", label: "Overdue" },
];

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monthStart = (iso: string, n: number): string =>
  new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 10);

/** The days a quick range covers, from `today` (a Malaysian YYYY-MM-DD). */
export function datePresetRange(key: DatePresetKey, today: string): { from?: string; to?: string } {
  switch (key) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "tomorrow": return { from: addDays(today, 1), to: addDays(today, 1) };
    case "thisWeek": {
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
      return { from: addDays(today, -dow), to: addDays(today, 6 - dow) };
    }
    case "thisMonth": return { from: monthStart(today, 0), to: addDays(monthStart(today, 1), -1) };
    case "lastMonth": return { from: monthStart(today, -1), to: addDays(monthStart(today, 0), -1) };
    case "last30": return { from: addDays(today, -29), to: today };
    case "overdue": return { to: addDays(today, -1) };
  }
}

/** A number typed in a Min / Max box, or null for blank or not a number. */
export const parseBound = (s: string): number | null =>
  s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s);

export function numberInRange(value: number | null, min: number | null, max: number | null): boolean {
  if (value == null || Number.isNaN(value)) return false;
  if (min != null && value < min) return false;
  if (max != null && value > max) return false;
  return true;
}
