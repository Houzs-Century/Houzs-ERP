type WarehouseAddress = {
  code?: string | null;
  location?: string | null;
  postcode?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
};

const tidy = (v: string | null | undefined): string => (v ?? '').trim().replace(/[\s,]+$/, '');
const words = (v: string): string => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** True when `part` is a piece of the address on its own, or sits in the "<postcode> <town>" piece. A road named after a town ("Jalan Puchong") is not the town. */
const names = (text: string, part: string): boolean => {
  const want = words(part);
  return text.split(/[,\n]/).map(words)
    .some((piece) => piece === want || (/^\d{5,6} /.test(`${piece} `) && ` ${piece} `.includes(` ${want} `)));
};

/** Street, postcode + city, state, and the country when it is not Malaysia. A part the street already gives is not repeated. */
export function warehouseFullAddress(wh: WarehouseAddress): string | null {
  const street = tidy(wh.location);
  const fresh = (v: string | null | undefined, before: string): string => {
    const part = tidy(v);
    return part && !names(before, part) ? part : '';
  };
  const town = [fresh(wh.postcode, street), fresh(wh.city, street)].filter(Boolean).join(' ');
  const state = fresh(wh.state, `${street}, ${town}`);
  const country = tidy(wh.country).toLowerCase() === 'malaysia' ? '' : fresh(wh.country, street);
  return [street, town, state, country].filter(Boolean).join(', ') || null;
}

/** The DELIVER TO fields of a PO / PC Order printout. The name is the warehouse CODE only (owner 2026-07-24). */
export function warehouseDeliverTo(
  wh: WarehouseAddress | null | undefined,
): { purchase_location_name: string | null; delivery_address: string | null } {
  return { purchase_location_name: wh?.code ?? null, delivery_address: wh ? warehouseFullAddress(wh) : null };
}
