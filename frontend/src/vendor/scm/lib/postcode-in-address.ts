import type { LocalityRow } from './localities-queries';

/** Which DP job types need a postcode: the shared rule, re-exported under the
 *  name the DP forms use. */
export { POSTCODE_REQUIRED_JOB_TYPES as DP_POSTCODE_REQUIRED_JOB_TYPES } from '../../shared/dp-postcode-rule';

export const postcodeCandidates = (...texts: ReadonlyArray<string | null | undefined>): string[] => {
  const out = new Set<string>();
  for (const t of texts) for (const digits of (t ?? '').match(/\d+/g) ?? []) if (digits.length === 5) out.add(digits);
  return [...out];
};

/** The one known postcode in the texts, or null (none, or more than one). */
export const knownPostcodeInText = (
  rows: readonly LocalityRow[],
  texts: ReadonlyArray<string | null | undefined>,
): string | null => {
  const known = new Set(rows.map((r) => r.postcode));
  const hits = postcodeCandidates(...texts).filter((p) => known.has(p));
  return hits.length === 1 ? hits[0] : null;
};
