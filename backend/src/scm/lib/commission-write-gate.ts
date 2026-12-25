import type { MiddlewareHandler } from 'hono';
import type { Env, Variables } from '../env';
import { moneyWriteDenial } from '../../services/positionPolicy';
import { hasHouzsPerm } from './houzs-perms';

export const COMMISSION_WRITE_PERM = 'scm.payment_voucher.post';

const NO_TITLE_REASON =
  'Closing, reopening and adjusting Event Commission is handled by Finance. Ask Finance to do it.';

type Caller = NonNullable<Variables['houzsUser']>;

/**
 * Who may change what Event Commission pays (security audit ERP-09, 2026-12-15).
 * A caller with a Title follows the money-write rule of the accounting area
 * (`moneyWriteDenial`). A caller with no Title, which that rule lets through,
 * must hold `scm.payment_voucher.post` (or `*`). Returns the refusal, or null.
 */
export function commissionWriteRefusal(user: Caller | undefined, holdsPostKey: boolean): string | null {
  if (!user) return NO_TITLE_REASON;
  const denial = moneyWriteDenial(user, 'scm.finance.accounting', 'POST');
  if (denial) return denial;
  if (user.position_policy || user.position_name) return null;
  return holdsPostKey ? null : NO_TITLE_REASON;
}

/** Router middleware: refuses every write under `/commission/*` that `commissionWriteRefusal` refuses. */
export const commissionWriteGate: MiddlewareHandler<{ Bindings: Env; Variables: Variables }> = async (c, next) => {
  const m = c.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    await next();
    return;
  }
  const refused = commissionWriteRefusal(c.get('houzsUser'), hasHouzsPerm(c, COMMISSION_WRITE_PERM));
  if (refused) return c.json({ error: 'forbidden', code: 'commission_write_finance_only', message: refused }, 403);
  await next();
};
