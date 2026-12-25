/** Longest a single pause value can keep the deploy watchdog quiet. */
export const MAX_PAUSE_MS = 24 * 60 * 60 * 1000;

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * `firstSeen` is when this exact value was first met, so that a time far ahead
 * ends 24 hours after that and does not slide forward on every tick.
 */
export function decidePause({ value, firstSeen, now }) {
  const text = (value ?? "").trim();
  if (!text) return { paused: false, until: null, problem: null };
  const asked = ISO_WITH_ZONE.test(text) ? Date.parse(text) : NaN;
  if (Number.isNaN(asked)) {
    return { paused: false, until: null, problem: "not a date and time with a zone, such as 2026-01-31T18:00+08:00" };
  }
  const until = Math.min(asked, (firstSeen ?? now) + MAX_PAUSE_MS);
  return { paused: now < until, until, problem: null };
}
