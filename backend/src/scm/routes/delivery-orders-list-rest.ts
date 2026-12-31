import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { supabaseAuth } from '../middleware/auth';
import { scopeToCompany } from '../lib/companyScope';
import { eager } from '../lib/concurrency';
import { attachDoLines } from '../lib/do-list-lines';
import { buildDoListRows } from '../lib/do-list-rows';
import { canViewAllSales, canViewScmFinance } from '../lib/houzs-perms';
import { wantsListMrpRefresh } from '../lib/list-mrp-source';
import { resolveSalesScopeIds } from '../lib/salesScope';
import { DO_LIST_HEADER, DO_LIST_ROW_DEPS } from './delivery-orders-mfg';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Row = { id: string } & Record<string, unknown>;

const MAX_IDS = 100;

export async function doListRestHandler(c: Ctx) {
  const sb = c.get('supabase');
  const canViewAll = canViewAllSales(c);
  const houzsUserId = c.get('houzsUser')?.id;
  if (!canViewAll && houzsUserId == null) {
    return c.json({ error: 'Your account is not linked to a Houzs user, so delivery orders cannot be shown — please contact IT.' }, 403);
  }
  const ids = [...new Set((c.req.query('ids') ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return c.json({ rest: {}, mrp: null });
  if (ids.length > MAX_IDS) return c.json({ error: 'too_many_ids', reason: `At most ${MAX_IDS} delivery orders can be read at once.` }, 400);

  const scopeIds = await resolveSalesScopeIds(sb, c.env, houzsUserId, canViewAll);
  let q = scopeToCompany(sb.from('delivery_orders').select(DO_LIST_HEADER), c).in('id', ids);
  if (scopeIds) q = q.in('salesperson_id', scopeIds);
  const head = await q;
  if (head.error) return c.json({ error: 'load_failed', reason: head.error.message }, 500);
  const raw = head.data as unknown as Row[];

  const building = buildDoListRows(sb, c, raw, DO_LIST_ROW_DEPS, wantsListMrpRefresh(c));
  const followed = building.then((built) => built.followed);
  void Promise.allSettled([followed]);
  const withLines: Row[] = raw.map((r) => ({ ...r }));
  const attaching = eager(attachDoLines(sb, c, withLines, { charges: canViewScmFinance(c), followed }));
  const { rows, mrp } = await building;
  const attached = (await attaching)();
  if (attached.error) return c.json({ error: 'lines_read_failed', reason: attached.error }, 500);

  const headerKeys = new Set(raw.flatMap((r) => Object.keys(r)));
  const rest = Object.fromEntries(rows.map((r, i) => [
    r.id,
    Object.fromEntries(Object.entries({ ...r, ...withLines[i] }).filter(([k]) => !headerKeys.has(k))),
  ]));
  return c.json({ rest, mrp });
}

export const deliveryOrdersListRest = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryOrdersListRest.use('*', supabaseAuth);
deliveryOrdersListRest.get('/list-rest', doListRestHandler);
