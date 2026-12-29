import { useQuery } from '@tanstack/react-query';
import { fmtSen } from '../../../../../shared/src/vendor/shared/format';
import { tms } from '../../../lib/tmsClient';
import { newParcels, plannedParcels, type ParcelDetails, type SoPlan } from './spx-parcels';

type ParcelToEstimate = { warehouseId: string; recipient: { address: string | null; postcode: string | null }; details: ParcelDetails };
/** SPX's fee for one parcel, or why there is none. */
export type FeeEstimate = { feeSen: number | null; problem: string | null };

export const FEE_TOTAL = 'Estimated shipping fee';
export const FEE_HINT = 'The fee is an estimate from SPX. It is shown and recorded only; it is not posted to accounts.';
const ASKING = 'Asking SPX...';
const GO_ON = 'You can still create the SPX orders.';

/** The parcels of `POST /parcels/fee-estimates`. The customer's name and phone are not sent. */
export function parcelsToEstimate(plans: readonly SoPlan[]): ParcelToEstimate[] {
  const planned = plannedParcels(plans);
  return newParcels(plans).map(({ warehouseId, details }, i) => {
    const { address, postcode } = planned[i]!.shipTo;
    return { warehouseId, recipient: { address, postcode }, details };
  });
}

/** The fee of each parcel in the order asked, the total, and what staff must know about it, in words. */
export function feeWords(count: number, answer: 'asking' | Error | readonly FeeEstimate[]) {
  const each = (text: string) => Array.from({ length: count }, () => ({ text, missing: false }));
  if (answer === 'asking') return { parcels: each(ASKING), total: ASKING, note: 'You can create the SPX orders without waiting for the fee.' };
  if (answer instanceof Error) return { parcels: each('-'), total: '-', note: `The fee estimate could not be loaded. ${answer.message} ${GO_ON}` };
  const fees = Array.from({ length: count }, (_, i) => answer[i]?.feeSen ?? null);
  const known = fees.filter((f) => f !== null);
  const missing = count - known.length;
  const left = missing === count ? 'There is no fee estimate.' : `${missing} of ${count} parcels ${missing === 1 ? 'has' : 'have'} no fee estimate and ${missing === 1 ? 'is' : 'are'} not in this total.`;
  return {
    parcels: fees.map((f, i) => (f === null ? { text: answer[i]?.problem ?? 'No fee estimate.', missing: true } : { text: fmtSen(f), missing: false })),
    total: known.length === 0 ? '-' : fmtSen(known.reduce((sum, f) => sum + f, 0)),
    note: missing === 0 ? null : `${left} ${GO_ON}`,
  };
}

/**
 * What SPX would charge for the parcels of an `open` step 2. The parcels are the query's key: the same parcels are asked
 * once, also after Back, and changed ones are asked anew. `again` is there when a fee is missing. Nothing waits for it.
 */
export function useFeeEstimates(plans: readonly SoPlan[], open: boolean) {
  const parcels = open ? parcelsToEstimate(plans) : [];
  const fees = useQuery({
    enabled: open,
    queryKey: ['spx-fee-estimates', parcels],
    queryFn: () => tms.ask<{ estimates: FeeEstimate[] }>('/parcels/fee-estimates', { courier: 'SPX', parcels }).then((r) => r.estimates),
    staleTime: 'static',
    retry: false,
  });
  const asking = fees.isFetching || fees.isPending;
  const words = feeWords(parcels.length, asking ? 'asking' : fees.error ?? fees.data);
  return { ...words, again: asking || words.note === null ? null : () => void fees.refetch() };
}
