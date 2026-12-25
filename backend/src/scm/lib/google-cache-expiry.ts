/** Google Maps terms (Routes B.20.3, Geocoding B.6.3.1): latitude and longitude may be kept 30 days.
 *  One day of margin so a late nightly run still never holds a 30-day-old value (owner 2026-12-17).
 *  The database deletes on this window itself: pg_cron job google-cache-expiry, migration 20261217T1600. */
export const GOOGLE_CACHE_DAYS = 29;
/** A lorry day past the window keeps its distance and time; its stop coordinates are replaced by this. */
export const EXPIRED_STOP_KEY = 'expired';

const DAY_MS = 86_400_000;

/** The oldest fetch time still inside the window. PURE. */
export const googleCacheCutoff = (now: Date): string => new Date(now.getTime() - GOOGLE_CACHE_DAYS * DAY_MS).toISOString();

/** A route date (YYYY-MM-DD, Malaysia) whose Google figures are past the window: never asked again. PURE. */
export function isPastGoogleWindow(date: string, now: Date): boolean {
  const oldest = new Date(now.getTime() + 8 * 3_600_000 - GOOGLE_CACHE_DAYS * DAY_MS).toISOString().slice(0, 10);
  return date < oldest;
}
