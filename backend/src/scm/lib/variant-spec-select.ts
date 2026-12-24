import { VARIANT_SPEC_FIELDS, type VariantAttrs } from '../shared/variant-key';

/** Select list that reads only the specification out of a `variants` column. */
export const VARIANT_SPEC_SELECT = VARIANT_SPEC_FIELDS.map((f) => `${f}:variants->${f}`).join(', ');

/** The specification of a row read with VARIANT_SPEC_SELECT. */
export const variantSpecOf = (row: object): VariantAttrs =>
  Object.fromEntries(VARIANT_SPEC_FIELDS.map((f) => [f, (row as Record<string, unknown>)[f]])) as VariantAttrs;
