import type { Context, MiddlewareHandler } from 'hono';
import type { Env, Variables } from '../env';
import { writeAudit } from '../../services/audit';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** What a successful export answer carried: the first array is the documents, `lineCount` the lines. */
export function exportCounts(body: unknown): { documents: number | null; lines: number | null } {
  if (!body || typeof body !== 'object') return { documents: null, lines: null };
  const record = body as Record<string, unknown>;
  const list = Object.values(record).find(Array.isArray);
  return {
    documents: list ? list.length : null,
    lines: typeof record.lineCount === 'number' ? record.lineCount : null,
  };
}

/**
 * Writes one `scm.export` audit row per successful export window: who, which
 * document list, the filters asked for and how many documents and lines left
 * (security audit ERP-17). A refused or failed export writes nothing.
 */
export function auditExport(docType: string): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> {
  return async (c: Ctx, next) => {
    await next();
    if (c.res.status !== 200) return;
    let counts = { documents: null as number | null, lines: null as number | null };
    try {
      counts = exportCounts(await c.res.clone().json());
    } catch (e) {
      console.warn('[export-audit] answer was not JSON:', e instanceof Error ? e.message : String(e));
    }
    const user = c.get('houzsUser');
    const filters = Object.fromEntries(new URL(c.req.url).searchParams);
    await writeAudit(c.env, {
      action: 'scm.export',
      entityType: docType,
      summary: `Exported ${counts.documents ?? '?'} ${docType} document(s), ${counts.lines ?? '?'} line(s)`,
      meta: { companyId: c.get('companyId') ?? null, filters, documents: counts.documents, lines: counts.lines },
      actorId: user?.id ?? null,
      actorEmail: user?.email ?? null,
      ip: c.req.header('CF-Connecting-IP') ?? null,
      requestId: (c.get('requestId' as never) as string | undefined) ?? null,
    });
  };
}
