import { Hono } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId } from '../lib/companyScope';
import { canViewScmFinance } from '../lib/houzs-perms';
import { loadOnLoan } from '../lib/loan-warehouse';

export const cnOnLoan = new Hono<{ Bindings: Env; Variables: Variables }>();
cnOnLoan.use('*', supabaseAuth);

cnOnLoan.get('/on-loan', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const raw = c.req.query('noteId') ?? null;
  const noteId = raw && z.string().uuid().safeParse(raw).success ? raw : null;
  if (raw && !noteId) return c.json({ error: 'invalid_note_id', message: 'noteId must be a Consignment Note id.' }, 400);
  const res = await loadOnLoan(c.get('supabase'), co.companyId, noteId);
  if (!res.ok) return c.json({ error: 'load_failed', message: res.reason }, 500);
  const finance = canViewScmFinance(c);
  return c.json({ enabled: res.enabled, rows: finance ? res.rows : res.rows.map(({ valueSen: _v, ...r }) => r) });
});
