
import { useAuth as useHouzsAuth } from '../../../auth/AuthContext';
import { scmAreaEnforced } from '../../../auth/scmAreaEnforced';

export type MoneyInGates = {
  paperKeys: boolean;
  createKeys: boolean;
};

export function useMoneyInGates(): MoneyInGates {
  const { user, can, pageAccess } = useHouzsAuth();
  const shared = (!scmAreaEnforced(user, 'scm.finance.money_in') && can('scm.access')) || pageAccess('scm.finance.money_in') !== 'none';
  return {
    paperKeys: shared || can('scm.payment_voucher.post') || can('scm.sales_order.write'),
    createKeys: shared || can('scm.payment_voucher.create'),
  };
}
