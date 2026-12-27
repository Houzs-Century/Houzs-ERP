// Fetching the SO headers the OPEX Commission report's revenue split folds. The walk is
// @2990s/shared/pos/commission-orders, the rules commission-revenue.ts there.

import { useQuery } from '@tanstack/react-query';
import { readCommissionRevenue, type CommissionRevenue } from '@2990s/shared/pos/commission-orders';
import { authedFetch } from './apiClient';
import { fetchDeliveryFeeDeductions } from './commission-api';

export type { CommissionOrder, CommissionRevenue } from '@2990s/shared/pos/commission-orders';

export function useCommissionRevenue(from: string, to: string) {
  return useQuery<CommissionRevenue>({
    queryKey: ['hr', 'commission-revenue', from, to],
    enabled: Boolean(from) && Boolean(to),
    staleTime: 30_000,
    queryFn: () => readCommissionRevenue(authedFetch, fetchDeliveryFeeDeductions, from, to),
  });
}
