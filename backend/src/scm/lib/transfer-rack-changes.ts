import { fieldChange, type FieldChange } from './entity-audit';

type RackLine = { item_code: string; rack_id: string | null };

/** The History rows for a stock-transfer edit that moved lines' destination
 *  racks: one `rack` row per changed line, "<SKU>: <old rack>" to
 *  "<SKU>: <new rack>", or nothing when no rack changed. Lines pair by position,
 *  as the same-bucket edit pairs them. `label` names a rack id; an unknown id
 *  prints as itself. */
export function transferRackChanges(
  before: ReadonlyArray<RackLine>,
  after: ReadonlyArray<RackLine>,
  label: (rackId: string) => string,
): FieldChange[] {
  const name = (id: string | null): string => (id ? label(id) : 'No rack');
  const out: FieldChange[] = [];
  const n = Math.max(before.length, after.length);
  for (let i = 0; i < n; i++) {
    const o = before[i];
    const a = after[i];
    if (!o || !a || o.item_code !== a.item_code) continue;
    if ((o.rack_id ?? null) === (a.rack_id ?? null)) continue;
    const ch = fieldChange('rack', `${o.item_code}: ${name(o.rack_id)}`, `${a.item_code}: ${name(a.rack_id)}`);
    if (ch) out.push(ch);
  }
  return out;
}
