
import { useAuth as useHouzsAuth } from '../../../auth/AuthContext';
import { scmAreaEnforced } from '../../../auth/scmAreaEnforced';

/** The area the Money in routes are guarded by (App.tsx ScmGuard), so the buttons follow the same matrix cell (HC-0305). */
export const MONEY_IN_ROUTE_AREA = 'scm.finance.accounting';

export type MoneyInGates = {
  paperKeys: boolean;
  createKeys: boolean;
};

export function useMoneyInGates(): MoneyInGates {
  const { user, can, pageAccess } = useHouzsAuth();
  const shared = (!scmAreaEnforced(user, MONEY_IN_ROUTE_AREA) && can('scm.access')) || pageAccess(MONEY_IN_ROUTE_AREA) !== 'none';
  return {
    paperKeys: shared || can('scm.payment_voucher.post') || can('scm.sales_order.write'),
    createKeys: shared || can('scm.payment_voucher.create'),
  };
}
