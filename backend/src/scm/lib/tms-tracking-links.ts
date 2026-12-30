import type { Env } from '../../types';

/** The SO a tracking code is for, from `GET /internal/erp/tracking-links` (Houzs-TMS contracts/tms-internal.openapi.json). */
export type LinkOwner = { companyId: number; soNumber: string };
export type LinkAnswer = { kind: 'owner'; owner: LinkOwner } | { kind: 'unknown' } | { kind: 'no_answer' };

const WAIT_MS = 5_000;
const KEEP_SECONDS = 90 * 86_400;
const keptAt = (code: string) => `track-link:${code}`;

/** The shape of a code: 22 random characters, with room for the TMS to change the length. */
export const TRACKING_CODE_RE = /^[A-Za-z0-9_-]{16,64}$/;

const isOwner = (v: unknown): v is LinkOwner => {
  const o = v as Partial<LinkOwner> | null;
  return !!o && Number.isInteger(o.companyId) && typeof o.soNumber === 'string' && o.soNumber !== '';
};

async function askTms(env: Env, code: string): Promise<LinkAnswer> {
  const { TMS: tms, ERP_SERVICE_TOKEN: key } = env;
  if (!tms || !key) return { kind: 'no_answer' };
  try {
    const res = await tms.fetch(`http://tms.internal/internal/erp/tracking-links?code=${encodeURIComponent(code)}`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = await res.json<unknown>();
    if (res.status === 404 && (body as { error?: string } | null)?.error === 'unknown_link') return { kind: 'unknown' };
    if (!res.ok || !isOwner(body)) throw new Error(`the TMS answered ${res.status}`);
    return { kind: 'owner', owner: { companyId: body.companyId, soNumber: body.soNumber } };
  } catch (e) {
    console.error('[tms-tracking-links] no owner from the TMS:', e instanceof Error ? e.message : e);
    return { kind: 'no_answer' };
  }
}

async function keptOwner(env: Env, code: string): Promise<LinkOwner | null> {
  try {
    const kept = await env.SESSION_CACHE?.get(keptAt(code), 'json');
    return isOwner(kept) ? kept : null;
  } catch (e) {
    console.error('[tms-tracking-links] could not read the kept owner:', e instanceof Error ? e.message : e);
    return null;
  }
}

async function change(what: Promise<void> | undefined): Promise<void> {
  try {
    await what;
  } catch (e) {
    console.error('[tms-tracking-links] could not change the kept owner:', e instanceof Error ? e.message : e);
  }
}

/**
 * Whose link this is. The TMS decides, so a revoked code stops at once. Its last answer is kept in KV and used only
 * while the TMS gives none, so the lorry part of a page opened before still works.
 */
export async function trackingLinkOwner(env: Env, code: string): Promise<LinkAnswer> {
  const [answer, kept] = await Promise.all([askTms(env, code), keptOwner(env, code)]);
  if (answer.kind === 'unknown') {
    if (kept) await change(env.SESSION_CACHE?.delete(keptAt(code)));
    return answer;
  }
  if (answer.kind === 'no_answer') return kept ? { kind: 'owner', owner: kept } : answer;
  const { companyId, soNumber } = answer.owner;
  if (kept?.companyId !== companyId || kept.soNumber !== soNumber) {
    await change(env.SESSION_CACHE?.put(keptAt(code), JSON.stringify(answer.owner), { expirationTtl: KEEP_SECONDS }));
  }
  return answer;
}
