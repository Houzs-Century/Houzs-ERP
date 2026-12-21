// ----------------------------------------------------------------------------
// accounting-settlement-sold-by — a merchant report line that is another
// company's sale (owner 2026-11-17: 2990's swipes on Houzs's AEON terminal,
// 「houzs 那边的报表要确定这些和refund给2990 contra 掉」), a DuitNow QR line
// included (owner 2026-12-21). Two doors:
//
//   GET  /accounting/settlement/other-companies — `companies`: those with books
//        here (scm.acc_company_links), each with the account kept for it;
//        `others`: the related parties this company only keeps an account for;
//   POST /accounting/settlement/rows/:id/sold-by { companyId | accountCode, note? }
//        — the line confirmed as that company's sale: one SETTLEFOR journal onto
//        the account (acc/settlement-sold-by), a card report's statement charge,
//        and the bank side following as after any confirm.
//
// Undo is the ordinary Undo of a confirmed line (settlementRowUnconfirm), which
// reverses the SETTLEFOR journal for such a line.
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId } from '../lib/companyScope';
import { loadSoldByChoices, markSoldBy, type SoldByOwner } from '../../acc/settlement-sold-by';
import { bankFollows, settlementGuard } from './accounting-settlement';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const actorOf = (c: Ctx): string | null => (c.get('houzsUser') as { name?: string } | undefined)?.name ?? null;

const PERSON_CAN_FIX = new Set(['already_confirmed', 'ignored', 'not_a_sale', 'linked', 'no_link', 'link_account_unusable', 'no_bank', 'booked_elsewhere']);

/** The company the press names, or null when it names none. */
const ownerOfBody = (body: Record<string, unknown>): SoldByOwner | null => {
  if (typeof body.accountCode === 'string' && body.accountCode.trim() !== '') return { accountCode: body.accountCode.trim() };
  const companyId = Number(body.companyId);
  return Number.isInteger(companyId) && companyId > 0 ? { companyId } : null;
};

export const settlementOtherCompanies = settlementGuard(async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const got = await loadSoldByChoices(c.get('supabase'), co.companyId);
  if (!got.ok) return c.json({ error: got.status, message: got.reason }, 500);
  return c.json({ companies: got.links, others: got.others });
});


export const settlementRowSoldBy = settlementGuard(async (c: Ctx) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const rowId = Number(c.req.param('id'));
  if (!Number.isInteger(rowId)) return c.json({ error: 'bad_id' }, 400);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const body: Record<string, unknown> = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const to = ownerOfBody(body);
  if (!to) return c.json({ error: 'no_company', message: 'Say which company sold it.' }, 400);
  if ('companyId' in to && to.companyId === co.companyId) {
    return c.json({ error: 'own_company', message: 'This company\'s own sale is confirmed against its payment, not here.' }, 400);
  }
  const note = typeof body.note === 'string' ? body.note : null;

  const sb = c.get('supabase');
  const actor = actorOf(c);
  const r = await markSoldBy(sb, { companyId: co.companyId, rowId, to, note, userName: actor });
  if (!r.ok) {
    const status = r.status === 'not_found' ? 404 : PERSON_CAN_FIX.has(r.status) ? 409 : 500;
    return c.json({ error: r.status, message: r.reason }, status);
  }
  /* The report may now be wholly confirmed, so its payout, and a QR line's own credit, can match itself (owner: 我只要对一边). */
  return c.json({ ...r, bank: await bankFollows(sb, co.companyId, [r.batchId], actor) });
});
