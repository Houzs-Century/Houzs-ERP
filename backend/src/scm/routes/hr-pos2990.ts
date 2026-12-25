// ----------------------------------------------------------------------------
// /hr/pos-2990/commission/* — 2990's commission scheme, reached from the ERP.
//
// Owner 2026-12-09 (his pick B): 2990's commission settings live in ONE place,
// the 2990 POS database, and the ERP's 2990 HR screens read and write that copy
// through the POS API, with the same maths as the POS (the POS screens and
// engine are vendored under frontend/src/vendor/pos2990).
//
// Why a proxy: the browser cannot call api.2990shome.com from the ERP origin
// (2990's CORS allows only its own sites), and the ERP service worker caches
// same-origin GETs outside /api. So the vendored client calls this route, and
// it forwards to the POS with the caller's own Houzs bearer. The POS checks that
// bearer against Houzs /auth/me and gates on scm.hr.read / scm.hr.manage itself;
// the checks here repeat them so a caller the ERP would refuse never reaches it.
//
// Houzs (company 1) never comes here: its commission stays in routes/hr.ts.
// ----------------------------------------------------------------------------

import { Hono, type Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { allowedCompanyIds } from '../lib/companyScope';
import { POS_2990_API } from '../lib/pos-2990-kpi-rules';
import { outsideBearer } from '../lib/outside-bearer';
import type { Env, Variables } from '../env';

export const hrPos2990 = new Hono<{ Bindings: Env; Variables: Variables }>();

hrPos2990.use('*', supabaseAuth);

/** companies.id of 2990's Home — the only company whose scheme lives in the POS. */
export const COMPANY_2990 = 2;

const UPSTREAM_TIMEOUT_MS = 15_000;

/** A read needs scm.hr.read (or manage); every other forwarded verb writes. */
export type Pos2990Access = 'read' | 'write';

/** The POS path for a request path, or null when it is not a commission path.
 *  Only `/commission` and below are forwarded; a dot segment never is. */
export function posCommissionPath(pathname: string): string | null {
  const at = pathname.indexOf('/pos-2990/commission');
  if (at < 0) return null;
  const rest = pathname.slice(at + '/pos-2990'.length);
  if (!/^\/commission(\/[A-Za-z0-9._~%-]+)*\/?$/.test(rest)) return null;
  if (rest.split('/').some((seg) => seg === '.' || seg === '..' || /%2e/i.test(seg))) return null;
  return rest;
}

/** Who may pass: the HR keys the POS itself asks for, and a grant to 2990.
 *  `allowed` undefined is the ERP's unrestricted (single-company) state. */
export function pos2990Refusal(input: {
  access: Pos2990Access;
  canRead: boolean;
  canManage: boolean;
  allowed: number[] | undefined;
}): { status: 403; error: string; reason: string } | null {
  if (input.allowed !== undefined && !input.allowed.includes(COMPANY_2990)) {
    return { status: 403, error: 'forbidden', reason: 'This account is not granted 2990, so it cannot open 2990\'s commission.' };
  }
  if (input.access === 'write') {
    return input.canManage ? null : { status: 403, error: 'forbidden', reason: 'missing scm.hr.manage' };
  }
  return input.canRead || input.canManage ? null : { status: 403, error: 'forbidden', reason: 'missing scm.hr.read' };
}

/** Forward one request to 2990's API: method, query, body, the caller's
 *  bearer and content-type — nothing else. The answer comes back as is. */
export async function forwardToPos2990(
  req: { method: string; path: string; search: string; authorization: string; contentType: string | undefined; body: string | undefined },
  fetcher: typeof fetch,
): Promise<Response> {
  const headers: Record<string, string> = { authorization: req.authorization };
  if (req.contentType) headers['content-type'] = req.contentType;
  let res: Response;
  try {
    res = await fetcher(`${POS_2990_API}${req.path}${req.search}`, {
      method: req.method,
      headers,
      ...(req.body === undefined ? {} : { body: req.body }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return new Response(
      JSON.stringify({ error: 'pos_unreachable', reason: '2990\'s commission service did not answer. Please try again in a moment.' }),
      { status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    );
  }
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

type Pos2990Context = Context<{ Bindings: Env; Variables: Variables }>;

hrPos2990.get('/commission/*', (c) => handle(c, 'read'));
hrPos2990.post('/commission/*', (c) => handle(c, 'write'));
hrPos2990.put('/commission/*', (c) => handle(c, 'write'));
hrPos2990.patch('/commission/*', (c) => handle(c, 'write'));
hrPos2990.delete('/commission/*', (c) => handle(c, 'write'));

async function handle(c: Pos2990Context, access: Pos2990Access): Promise<Response> {
  const url = new URL(c.req.url);
  const path = posCommissionPath(url.pathname);
  if (!path) return c.json({ error: 'not_found', reason: 'Not a 2990 commission path.' }, 404);

  const refusal = pos2990Refusal({
    access,
    canRead: hasHouzsPerm(c, 'scm.hr.read'),
    canManage: hasHouzsPerm(c, 'scm.hr.manage'),
    allowed: allowedCompanyIds(c),
  });
  if (refusal) return c.json({ error: refusal.error, reason: refusal.reason }, refusal.status);

  const authorization = outsideBearer(c.req.header('authorization'));
  if (!authorization) return c.json({ error: 'unauthorized', reason: 'No bearer that may be forwarded to 2990.' }, 401);

  return forwardToPos2990({
    method: c.req.method.toUpperCase(),
    path,
    search: url.search,
    authorization,
    contentType: c.req.header('content-type'),
    body: access === 'read' ? undefined : await c.req.text(),
  }, fetch);
}
