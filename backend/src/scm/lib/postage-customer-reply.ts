import { normalizePhone } from '../shared/phone';
import { canonicalizeMyState, isCanonicalMyState } from './canonical-state';

/** `mfg_sales_orders.postage_address_status`. */
export type PostageAddressStatus = 'CONFIRMED' | 'TO_UPDATE';
export type PostageReplyEvent = 'postage_confirm' | 'postage_amend';
/** The six fields of the customer's form (Backend requirements section 5). */
export type ReplyFields = { name: string; phone: string; address: string; postcode: string; city: string; state: string };
/** `mfg_sales_orders.postage_customer_reply`. `words`: the reply as sent. `problem`: why staff must look, null when it was used.
 *  `fields`: null when the reply was one text; with a `problem` they are as typed, not checked. */
export type CustomerReply = { at: string; event: PostageReplyEvent; words: string; problem: string | null; fields: ReplyFields | null };

/** The most of a reply that is kept. A longer one says that it was cut. */
export const REPLY_WORDS_MAX = 2000;
/** The longest address the form takes (section 5). */
export const REPLY_ADDRESS_MAX = 256;

const FORM: ReadonlyArray<[keyof ReplyFields, string, string]> = [
  ['name', 'recipient_name', 'name'], ['phone', 'recipient_phone', 'phone'], ['address', 'address', 'address'],
  ['postcode', 'postcode', 'postcode'], ['city', 'city', 'city'], ['state', 'state', 'state'],
];

const textOf = (v: unknown): string => {
  const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
  return /^\{\w+\}$/.test(s) ? '' : s;
};
const kept = (words: string): string => (words.length <= REPLY_WORDS_MAX ? words : `${words.slice(0, REPLY_WORDS_MAX)} [cut at ${REPLY_WORDS_MAX} characters]`);

function problemOfFields(f: ReplyFields, sent: number): string | null {
  if (sent === 0) return 'The customer wants to change the address but sent no text.';
  if (sent === 1 && f.address) return 'The customer sent the address as one text, not in separate fields.';
  const missing = FORM.filter(([key]) => f[key] === '').map(([, , label]) => label);
  if (missing.length > 0) return `The reply has no ${missing.join(', ')}.`;
  if (!/^\d{5}$/.test(f.postcode)) return `Postcode "${f.postcode.slice(0, 20)}" is not 5 digits.`;
  const digits = f.phone.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 12) return 'The phone number does not have 9 to 12 digits.';
  if (f.address.length > REPLY_ADDRESS_MAX) return `The address is over ${REPLY_ADDRESS_MAX} characters.`;
  return isCanonicalMyState(canonicalizeMyState(f.state)) ? null : `"${f.state.slice(0, 40)}" is not a state of Malaysia.`;
}

/** PURE. What a `postage_confirm` / `postage_amend` callback says. */
export function parsePostageReply(event: PostageReplyEvent, body: Record<string, unknown>, at: string): CustomerReply {
  if (event === 'postage_confirm') return { at, event, words: 'Confirmed postage details', problem: null, fields: null };
  const f = Object.fromEntries(FORM.map(([key, from]) => [key, textOf(body[from])])) as ReplyFields;
  const given = FORM.filter(([key]) => f[key] !== '');
  const problem = problemOfFields(f, given.length);
  const words = kept(given.length === 1 && f.address ? f.address : given.map(([key, , label]) => `${label}: ${f[key]}`).join('\n'));
  if (problem) return { at, event, words, problem, fields: given.length > 1 ? f : null };
  return { at, event, words, problem, fields: { ...f, phone: normalizePhone(f.phone) ?? f.phone, state: canonicalizeMyState(f.state)! } };
}

/** PURE. True when two one-line addresses are the same place: letter case, spaces and punctuation do not count. */
export function sameAddressText(a: string, b: string): boolean {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return key(a) === key(b);
}
