import type { Context } from 'hono';
import { scopeToCompany } from './companyScope';

export type DoLineSoFacts = { remark: string | null; poNumbers: string[] };

type Rows<T> = { data: T[] | null; error: { message: string } | null };

/** The remark and the live PO numbers behind each SO line a delivery order's lines were raised from. */
export async function loadDoLineSoFacts(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Supabase client, untyped like every SCM lib that takes it
  sb: any,
  c: Context,
  soItemIds: string[],
): Promise<{ error: string } | { error: null; bySoItem: Map<string, DoLineSoFacts> }> {
  const bySoItem = new Map<string, DoLineSoFacts>();
  if (soItemIds.length === 0) return { error: null, bySoItem };

  const [soLines, poLines] = (await Promise.all([
    scopeToCompany(sb.from('mfg_sales_order_items').select('id, remark').in('id', soItemIds), c),
    scopeToCompany(sb.from('purchase_order_items').select('so_item_id, purchase_order_id').in('so_item_id', soItemIds), c),
  ])) as [Rows<{ id: string; remark: string | null }>, Rows<{ so_item_id: string | null; purchase_order_id: string | null }>];
  if (soLines.error) return { error: `sales order lines: ${soLines.error.message}` };
  if (poLines.error) return { error: `purchase order lines: ${poLines.error.message}` };

  const poIds = [...new Set((poLines.data ?? []).map((l) => l.purchase_order_id).filter((x): x is string => !!x))];
  const poNoById = new Map<string, string>();
  if (poIds.length > 0) {
    const pos = (await scopeToCompany(
      sb.from('purchase_orders').select('id, po_number, status').in('id', poIds), c,
    )) as Rows<{ id: string; po_number: string | null; status: string | null }>;
    if (pos.error) return { error: `purchase orders: ${pos.error.message}` };
    for (const p of pos.data ?? []) {
      if (p.po_number && String(p.status ?? '').toUpperCase() !== 'CANCELLED') poNoById.set(p.id, p.po_number);
    }
  }

  for (const l of soLines.data ?? []) bySoItem.set(l.id, { remark: l.remark, poNumbers: [] });
  for (const l of poLines.data ?? []) {
    const facts = l.so_item_id ? bySoItem.get(l.so_item_id) : undefined;
    const no = l.purchase_order_id ? poNoById.get(l.purchase_order_id) : undefined;
    if (facts && no && !facts.poNumbers.includes(no)) facts.poNumbers.push(no);
  }
  for (const facts of bySoItem.values()) facts.poNumbers.sort();
  return { error: null, bySoItem };
}
