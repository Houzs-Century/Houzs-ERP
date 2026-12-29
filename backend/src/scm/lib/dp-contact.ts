import { normalizePhone } from '../shared/phone';

export interface DpContact { contact_name: string | null; contact_phone: string | null }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

const isPhoneOnly = (v: string): boolean => {
  const digits = v.replace(/\D/g, '').length;
  return /^\+?[\d\s\-().]+$/.test(v) && digits >= 8 && digits <= 15;
};

/** A DP order's contact person and phone. A phone number typed as the person, with Phone left empty, is
 *  the phone: the board, the customer messages and the driver's Call button all read Phone. */
export function dpContact(row: { contact_name?: unknown; contact_phone?: unknown } | Record<string, unknown>): DpContact {
  const contact_name = text(row.contact_name);
  const contact_phone = text(row.contact_phone);
  if (contact_phone || !contact_name || !isPhoneOnly(contact_name)) return { contact_name, contact_phone };
  return { contact_name: null, contact_phone: normalizePhone(contact_name) ?? contact_name };
}
