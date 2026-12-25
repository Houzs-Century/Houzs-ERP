import { among, hasUnsafeText, oneLine } from "./mcp-safe-text";

/** A value as text: a string as it is, anything else as JSON. */
export const shownText = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return "";
  return JSON.stringify(v);
};

/** A value on one summary line. A string holding a line break or a hidden character is JSON-quoted with that character written out, so a value cannot fake a line of the summary (review 2026-12-15). */
export const show = (v: unknown): string => {
  if (v === undefined) return "(not shown)";
  if (v === null || v === "") return "(empty)";
  const t = shownText(v);
  if (!hasUnsafeText(t)) return t;
  return oneLine(typeof v === "string" ? JSON.stringify(t) : t);
};

/** A value among others on one line, quoted when it holds what separates them, so it cannot pass for another field. */
export const inLine = (v: unknown): string => (typeof v === "string" && v !== "" && show(v) === v ? among(v) : show(v));
