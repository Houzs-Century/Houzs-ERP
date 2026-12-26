const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** A calendar link given to an outside party works for one year from the day it was made. */
export function shareLinkInDate(createdAt: string | null, now: number): boolean {
  const text = String(createdAt ?? "").trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const made = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`);
  return Number.isFinite(made) && now - made < YEAR_MS;
}
