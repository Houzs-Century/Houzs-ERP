import type { SupabaseClient } from '@supabase/supabase-js';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';

type Sb = SupabaseClient<any, any, any>;

export type PiGrnPostedVerdict =
  | { ok: true; refusal: null }
  | { ok: true; refusal: { error: 'grn_not_posted'; message: string; grnNumbers: string[] } }
  | { ok: false; reason: string };

/**
 * A draft Purchase Invoice may be confirmed only while every Goods Receipt its
 * lines bill is still POSTED. A GRN cancelled after the draft was saved has
 * already reversed its stock, so confirming would book a payable for goods the
 * company no longer holds. A line with no GRN link is not checked here.
 */
export async function piGrnPostedVerdict(
  sb: Sb,
  companyId: number,
  grnItemIds: Array<string | null | undefined>,
): Promise<PiGrnPostedVerdict> {
  const ids = [...new Set(grnItemIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return { ok: true, refusal: null };
  const items = await chunkIn<{ grn_id: string | null }>(ids, (batch, from, to) =>
    scopeToCompanyId(sb.from('grn_items').select('grn_id').in('id', batch), companyId).range(from, to));
  if (items.error) return { ok: false, reason: `grn_items: ${items.error.message}` };
  const grnIds = [...new Set(items.data.map((r) => r.grn_id).filter((x): x is string => !!x))];
  const grns = await chunkIn<{ grn_number: string | null; status: string | null }>(grnIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('grns').select('grn_number, status').in('id', batch), companyId).range(from, to));
  if (grns.error) return { ok: false, reason: `grns: ${grns.error.message}` };
  const notPosted = grns.data
    .filter((g) => String(g.status ?? '').trim().toUpperCase() !== 'POSTED')
    .map((g) => g.grn_number ?? '(no number)')
    .sort();
  if (notPosted.length === 0) return { ok: true, refusal: null };
  return {
    ok: true,
    refusal: {
      error: 'grn_not_posted',
      message: `This invoice bills goods from ${notPosted.join(', ')}, which ${notPosted.length === 1 ? 'is' : 'are'} no longer posted (cancelled or still a draft). `
        + 'The goods were not received, so the invoice was NOT confirmed. Remove those lines, or cancel this draft.',
      grnNumbers: notPosted,
    },
  };
}
