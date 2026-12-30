import type { getSupabaseService } from '../../db/supabase';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';

type Sb = ReturnType<typeof getSupabaseService>;
type Sides = [number, number, number];

/** One piece of a product with its packing, as keyed in on the SKU Master. */
export type Pack = { weightG: number | null; sizeMm: Sides | null };
/** The newest parcel that held only this product, `qty` pieces of it, with the numbers staff used. */
export type LastParcel = { doNumber: string; at: string; qty: number; weightG: number; sizeMm: Sides | null };
/** What is known of a product's weight and size, for the parcel form. */
export type ItemMeasures = { pack: Pack | null; last: LastParcel | null };

const LAST_PARCELS = 500;
const MOST_G = 1_000_000;
const MOST_MM = 10_000;
const isWhole = (n: unknown, most: number): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= most;
const sidesOf = (l: number | null, w: number | null, h: number | null): Sides | null => (l && w && h ? [l, w, h] : null);

/** PURE. The product columns a PATCH changes, or why it is refused. */
export function packUpdates(body: { packWeightG?: unknown; packSizeMm?: unknown }): { ok: true; updates: Record<string, number | null> } | { ok: false; reason: string } {
  const updates: Record<string, number | null> = {};
  const { packWeightG: weight, packSizeMm: size } = body;
  if (weight !== undefined) {
    if (weight !== null && !isWhole(weight, MOST_G)) return { ok: false, reason: 'The weight must be over 0 and at most 1000 kg, or blank.' };
    updates.pack_weight_g = weight;
  }
  if (size !== undefined) {
    if (size !== null && !(Array.isArray(size) && size.length === 3 && size.every((s) => isWhole(s, MOST_MM)))) {
      return { ok: false, reason: 'The size needs a length, width and height over 0 and at most 1000 cm, or all three blank.' };
    }
    const [l, w, h] = (size ?? [null, null, null]) as Array<number | null>;
    Object.assign(updates, { pack_length_mm: l, pack_width_mm: w, pack_height_mm: h });
  }
  return { ok: true, updates };
}

type ProductRow = { code: string; pack_weight_g: number | null; pack_length_mm: number | null; pack_width_mm: number | null; pack_height_mm: number | null };
type DoRow = { id: string; do_number: string; created_at: string; courier_weight_g: number; courier_length_mm: number | null; courier_width_mm: number | null; courier_height_mm: number | null };

/**
 * The weight and size known for these products: their own data, and the newest of the last 500 parcels that held nothing else.
 * Null when they cannot be read.
 */
export async function readItemMeasures(sb: Sb, companyId: number, itemCodes: readonly string[]): Promise<((itemCode: string) => ItemMeasures) | null> {
  const codes = [...new Set(itemCodes)];
  if (codes.length === 0) return () => ({ pack: null, last: null });
  const [products, sent] = await Promise.all([
    chunkIn<ProductRow>(codes, (batch, from, to) =>
      pgrestIn(scopeToCompanyId(sb.from('mfg_products').select('code, pack_weight_g, pack_length_mm, pack_width_mm, pack_height_mm'), companyId), 'code', batch).order('code').range(from, to)),
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, created_at, courier_weight_g, courier_length_mm, courier_width_mm, courier_height_mm'), companyId)
      .eq('delivery_type', 'POSTAGE').gt('courier_weight_g', 0).order('created_at', { ascending: false }).order('id').range(0, LAST_PARCELS - 1),
  ]);
  if (products.error || products.truncated || sent.error) return null;
  const dos = (sent.data ?? []) as unknown as DoRow[];
  const items = await chunkIn<{ delivery_order_id: string; item_code: string; qty: number }>(dos.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, item_code, qty'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (items.error || items.truncated) return null;

  const goodsOf = new Map<string, Map<string, number>>();
  for (const i of items.data) {
    const goods = goodsOf.get(i.delivery_order_id) ?? new Map<string, number>();
    goodsOf.set(i.delivery_order_id, goods.set(i.item_code, (goods.get(i.item_code) ?? 0) + Number(i.qty)));
  }
  const last = new Map<string, LastParcel>();
  for (const d of dos) {
    const goods = [...(goodsOf.get(d.id) ?? [])];
    const [code, qty] = goods[0] ?? ['', 0];
    if (goods.length !== 1 || qty <= 0 || last.has(code)) continue;
    last.set(code, { doNumber: d.do_number, at: d.created_at, qty, weightG: d.courier_weight_g, sizeMm: sidesOf(d.courier_length_mm, d.courier_width_mm, d.courier_height_mm) });
  }
  const pack = new Map(products.data.map((p) => [p.code, { weightG: p.pack_weight_g, sizeMm: sidesOf(p.pack_length_mm, p.pack_width_mm, p.pack_height_mm) }]));
  return (code) => ({ pack: pack.get(code) ?? null, last: last.get(code) ?? null });
}
