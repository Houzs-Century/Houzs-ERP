import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { scmAreaWritable } from '../middleware/area-guard';
import { companyCodeMap, requireActiveCompanyId } from '../lib/companyScope';
import { canViewAllSalesOrders, hasHouzsPerm } from '../lib/houzs-perms';
import { dpRowKey } from '../lib/dp-delivery-message';
import { formatLegKey, parseLegKey } from '../lib/assr-extra-legs';
import { doorOf, sheetRowsOf } from '../../lib/kept-calls';
import { upgradeCode } from '../../lib/system-upgrade';
import { failedAnswer, failedAnswers, settleFailed, type FailedItem } from '../../lib/system-upgrade-held';
import { answeredSince, sameQuestion } from '../../lib/chat-answer-landed';
import { answerRefs } from '../../services/heldAnswers';
import { writeAudit } from '../../services/audit';
import type { Env, Variables } from '../env';

export const keptAnswers = new Hono<{ Bindings: Env; Variables: Variables }>();
keptAnswers.use('*', supabaseAuth);

const AREA = 'scm.sales.orders';
const GONE = { error: 'This answer is no longer on the list. Refresh the page.' } as const;

type Said = Record<string, unknown>;
type Doc = { ref: string; companyId: number | null; docNo: string };

const DETAILS: readonly (readonly [string, string])[] = [
  ['delivery_date', 'New date'], ['reason', 'Reason'], ['address', 'Address'], ['house_type', 'House type'],
  ['delivery_purpose', 'Purpose'], ['need_disposal', 'Disposal needed'], ['disposal_item', 'Item to dispose'],
  ['recipient_name', 'Receiver'], ['recipient_phone', 'Receiver phone'], ['delivery_address', 'Delivery address'],
  ['remark', 'Remark'], ['note', 'Note'],
];

const saidBy = (item: FailedItem): Said => (item.body && typeof item.body === 'object' ? item.body as Said : {});
const eventOf = (item: FailedItem): string => String(saidBy(item).event ?? '').trim().toLowerCase();

function detailsOf(said: Said): { label: string; value: string }[] {
  return DETAILS.flatMap(([key, label]) => {
    const raw = said[key];
    const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim().slice(0, 300) : '';
    return value && !/^\{[a-z0-9_]+\}$/i.test(value) ? [{ label, value }] : [];
  });
}

type Db = Variables['supabase'];

const forOrders = (items: FailedItem[]): FailedItem[] => items.filter((i) => i.call === null || i.call.door === 'sheet');

function sheetRow(item: FailedItem, codes: Map<number, string>, companyId: number) {
  const { call } = item;
  if (!call || codes.get(companyId) !== call.sheetCompany) return null;
  return {
    id: item.id, at: item.at, why: item.why, event: 'sheet', orders: doorOf(call).refs(call).map((r) => r.replace(/^order:/, '')),
    details: sheetRowsOf(call).flatMap((row) => [
      ...(row.expiryDate ? [{ label: `${row.docNo} new delivery date`, value: row.expiryDate }] : []),
      ...(row.remark4 === null ? [] : [{ label: `${row.docNo} remark`, value: row.remark4 || 'Cleared' }]),
    ]),
    newer: false, retry: false,
  };
}

async function docsOf(env: Env, sb: Db, items: FailedItem[]): Promise<Map<string, Doc[]>> {
  const legItems = items.filter((i) => saidBy(i).leg !== undefined);
  const refs = [...new Set(items.filter((i) => !legItems.includes(i)).flatMap((i) => answerRefs(i.body)))];
  const cases = [...new Set(legItems.flatMap((i) => answerRefs(i.body).slice(0, 1)))];
  const orders: { doc_no: string; linked_ac_docno: string | null; company_id: number | string | null }[] = [];
  const jobs: { id: string; dp_no: string; company_id: number | string | null }[] = [];
  const caseCompany = new Map<string, number | null>();
  for (let i = 0; i < refs.length; i += 50) {
    const part = refs.slice(i, i + 50);
    const list = part.join(',');
    const [so, dp] = await Promise.all([
      sb.from('mfg_sales_orders').select('doc_no, company_id, linked_ac_docno').or(`doc_no.in.(${list}),linked_ac_docno.in.(${list})`).limit(200),
      sb.from('dp_orders').select('id, dp_no, company_id').in('dp_no', part).limit(200),
    ]);
    const error = so.error ?? dp.error;
    if (error) throw new Error(error.message);
    orders.push(...(so.data as typeof orders));
    jobs.push(...(dp.data as typeof jobs));
  }
  for (const ref of cases) {
    const row = await env.DB.prepare('SELECT company_id FROM assr_cases WHERE assr_no = ? LIMIT 1').bind(ref).first<{ company_id: number | null }>();
    if (row) caseCompany.set(ref, row.company_id == null ? null : Number(row.company_id));
  }
  const company = (id: number | string | null) => (id == null ? null : Number(id));
  return new Map(items.map((item): [string, Doc[]] => {
    const said = saidBy(item);
    if (said.leg !== undefined) {
      const [ref] = answerRefs(item.body);
      const { jobKind, seq } = parseLegKey(said.leg as string);
      return [item.id, ref && caseCompany.has(ref) ? [{ ref, companyId: caseCompany.get(ref) ?? null, docNo: `${ref}#${formatLegKey(jobKind, seq)}` }] : []];
    }
    return [item.id, answerRefs(item.body).flatMap((ref): Doc[] => {
      const so = orders.find((o) => o.doc_no === ref) ?? orders.find((o) => o.linked_ac_docno === ref);
      if (so) return [{ ref: so.doc_no, companyId: company(so.company_id), docNo: so.doc_no }];
      const dp = jobs.find((j) => j.dp_no === ref);
      return dp ? [{ ref, companyId: company(dp.company_id), docNo: dpRowKey(dp.id) }] : [];
    })];
  }));
}

async function hasNewer(sb: Db, item: FailedItem, docs: Doc[], all: FailedItem[]): Promise<boolean> {
  const event = eventOf(item);
  const refs = answerRefs(item.body);
  const onList = all.some((o) => o.id > item.id && saidBy(o).leg === saidBy(item).leg && sameQuestion(event, eventOf(o)) && answerRefs(o.body).some((r) => refs.includes(r)));
  if (onList) return true;
  for (const doc of docs) if (await answeredSince(sb, doc, event, item.at)) return true;
  return false;
}

function mine(docs: Doc[], companyId: number, isIt: boolean): Doc[] | null {
  const here = docs.filter((d) => d.companyId === companyId);
  if (here.length > 0) return here;
  return isIt && !docs.some((d) => d.companyId !== null) ? [] : null;
}

keptAnswers.get('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const code = upgradeCode(c.env);
  if (!code || !canViewAllSalesOrders(c) || !scmAreaWritable(c.get('houzsUser'), AREA)) return c.json({ rows: [] });
  const list = forOrders(await failedAnswers(c.env, code));
  if (list.length === 0) return c.json({ rows: [] });
  const all = list.filter((i) => i.call === null);
  const sb = c.get('supabase');
  const docs = await docsOf(c.env, sb, all);
  const isIt = hasHouzsPerm(c, '*');
  const rows = [];
  for (const item of list) {
    if (item.call) {
      const row = sheetRow(item, companyCodeMap(c), co.companyId);
      if (row) rows.push(row);
      continue;
    }
    const named = docs.get(item.id) ?? [];
    const here = mine(named, co.companyId, isIt);
    if (!here) continue;
    rows.push({
      id: item.id, at: item.at, why: item.why, event: eventOf(item) || null, orders: here.map((d) => d.ref),
      details: detailsOf(saidBy(item)), newer: await hasNewer(sb, item, named, all), retry: true,
    });
  }
  return c.json({ rows });
});

keptAnswers.post('/:id/:how{again|settled}', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canViewAllSalesOrders(c)) return c.json({ error: 'Only people who handle every sales order can do this.' }, 403);
  const code = upgradeCode(c.env);
  const id = c.req.param('id');
  const item = code ? await failedAnswer(c.env, code, id) : null;
  if (!code || !item || forOrders([item]).length === 0) return c.json(GONE, 404);
  if (item.call) {
    const row = sheetRow(item, companyCodeMap(c), co.companyId);
    if (!row) return c.json(GONE, 404);
    if (c.req.param('how') === 'again') return c.json({ error: 'Type the change in the order yourself, then take it off the list.' }, 409);
    if (!(await settleFailed(c.env, code, id, false))) return c.json(GONE, 404);
    const by = c.get('houzsUser');
    await writeAudit(c.env, {
      action: 'held_answer.settled', entityType: 'held_answer', entityId: id, summary: row.orders.join(', '), meta: { companyId: co.companyId, from: 'delivery sheet' },
      actorId: by?.id ?? null, actorEmail: by?.email ?? null,
    });
    return c.json({ ok: true });
  }
  const sb = c.get('supabase');
  const all = (await failedAnswers(c.env, code)).filter((i) => i.call === null);
  const docs = await docsOf(c.env, sb, all);
  const named = docs.get(id) ?? [];
  const here = mine(named, co.companyId, hasHouzsPerm(c, '*'));
  if (!here) return c.json(GONE, 404);
  const again = c.req.param('how') === 'again';
  if (again && await hasNewer(sb, item, named, all)) {
    return c.json({ error: 'The customer answered again later, so this older answer cannot be put in. Take it off the list.' }, 409);
  }
  if (!(await settleFailed(c.env, code, id, again))) return c.json(GONE, 404);
  const refs = answerRefs(item.body);
  const older = again ? [] : all.filter((o) => o.id < id && saidBy(o).leg === saidBy(item).leg && sameQuestion(eventOf(o), eventOf(item)) && answerRefs(o.body).every((r) => refs.includes(r)));
  for (const o of older) await settleFailed(c.env, code, o.id, false);
  const user = c.get('houzsUser');
  await writeAudit(c.env, {
    action: again ? 'held_answer.put_back' : 'held_answer.settled', entityType: 'held_answer', entityId: id,
    summary: here.map((d) => d.ref).join(', '), meta: { companyId: co.companyId, olderToo: older.length },
    actorId: user?.id ?? null, actorEmail: user?.email ?? null,
  });
  return c.json({ ok: true });
});
