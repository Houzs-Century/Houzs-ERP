/** The most entries one repeating booking makes in the copy. */
export const MAX_REPEAT = 60;

const MY_OFFSET_MS = 8 * 3_600_000;
const MAX_STEPS = 400;
const EVERY = new Set(["daily", "weekdays", "weekly", "monthly"]);

export const repeats = (repeat: unknown): boolean => EVERY.has(String(repeat));

/** Start times of a booking from `start`, up to and including the Malaysian day `until`. The first is always `start`. */
export function occurrences(start: number, repeat: string, until: string): number[] {
  const out = [start];
  if (!repeats(repeat)) return out;
  const last = Date.parse(`${until}T23:59:59+08:00`);
  const first = new Date(start + MY_OFFSET_MS);
  for (let i = 1; out.length < MAX_REPEAT && i <= MAX_STEPS; i++) {
    const day = new Date(first);
    if (repeat === "monthly") {
      day.setUTCMonth(first.getUTCMonth() + i, 1);
      day.setUTCDate(first.getUTCDate());
      // A month without that day is skipped.
      if (day.getUTCDate() !== first.getUTCDate()) continue;
    } else {
      day.setUTCDate(first.getUTCDate() + (repeat === "weekly" ? 7 * i : i));
    }
    const at = day.getTime() - MY_OFFSET_MS;
    if (!(at <= last)) break;
    if (repeat === "weekdays" && (day.getUTCDay() === 0 || day.getUTCDay() === 6)) continue;
    out.push(at);
  }
  return out;
}
