import { authedFetch as scmAuthedFetch } from '../../scm/lib/authed-fetch';
import { readAuthToken } from '../../../lib/authToken';

/** companies.id of 2990's Home: every read here is 2990's, whichever company
 *  the ERP has active, the way the POS reads the same API. */
export const POS_2990_COMPANY_ID = '2';

/** ERP stand-in for 2990's apps/pos/src/lib/apiClient.ts authedFetch: the same
 *  /api/scm path, read as 2990. */
export function authedFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  return scmAuthedFetch<T>(path, { ...init, headers: { ...headers, 'X-Company-Id': POS_2990_COMPANY_ID } });
}

/** The caller's ERP session token, which 2990's API checks against this ERP. */
export async function bearerToken(): Promise<string | null> {
  const token = readAuthToken();
  return token === '' ? null : token;
}
