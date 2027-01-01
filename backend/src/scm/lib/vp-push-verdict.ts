type VpPush = { skipped?: string; companies: ReadonlyArray<{ companyId: number; action: string; note?: string | null }> };

const NOTHING_TO_DO = new Set(['feed_off', 'not_configured', 'unchanged']);
const NOT_TAKEN = new Set(['failed', 'build_failed', 'retry', 'refused_unchanged']);

/** Passes a Venture Portal push through when it did its work, and throws when something was not read, not built, refused or
 *  not answered, so the job run is recorded as failed. Switched off or nothing changed is a good run. */
export function vpPushOrThrow<T extends VpPush>(r: T): T {
  if (r.skipped && !NOTHING_TO_DO.has(r.skipped)) throw new Error(`nothing sent: ${r.skipped}`);
  const bad = r.companies.filter((c) => NOT_TAKEN.has(c.action));
  if (bad.length) {
    throw new Error(bad.map((c) => `company ${c.companyId}: ${c.action}${c.note ? ` (${c.note})` : ''}`).join('; ').slice(0, 500));
  }
  return r;
}
