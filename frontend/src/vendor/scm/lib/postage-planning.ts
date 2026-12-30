import { useQuery } from '@tanstack/react-query';
import { authedFetch } from './authed-fetch';
import { ADDRESS_TO_UPDATE, type PostageAddressStatus } from './spx-parcels';
import type { PlanningOrder, PlanningResponse } from './delivery-planning-queries';

/** The value of `?state=` that opens the Postage Planning tab. It is not a delivery state: these orders are on no lorry tab. */
export const POSTAGE_TAB = 'POSTAGE';
export const POSTAGE_TAB_LABEL = 'Postage Planning';
export const POSTAGE_TAB_HELP = 'Accessories-only SOs, sent by courier (SPX).';
export const CONVERT_HELP = 'Convert to postage skips the customer reply.';
export const POSTAGE_KEY = ['delivery-planning', 'postage'] as const;

export type PostageItem = { itemCode: string; description: string | null; qty: number; valueSen: number };
/** One order whose goods still to deliver are all accessories, from `GET /delivery-planning/postage`. */
export type PostageRow = PlanningOrder & { items_left: PostageItem[]; items_left_sen: number; accessories_left: boolean; postage_address_status: PostageAddressStatus | null };
type PostageAnswer = { rows: PostageRow[]; regions: PlanningResponse['regions'] };

export function usePostagePlanning(enabled: boolean) {
  return useQuery({
    queryKey: POSTAGE_KEY,
    queryFn: () => authedFetch<PostageAnswer>('/delivery-planning/postage'),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/** True when the customer replied and staff must correct the address (backend postage-address-reply.ts). */
export const toUpdate = (o: Pick<PostageRow, 'postage_address_status'>): boolean => o.postage_address_status === 'TO_UPDATE';
/** Postage Confirm moves the SO to "Done Postage" (backend delivery-message-kinds.ts). */
export const addressStatus = (o: Pick<PostageRow, 'delivery_message_status' | 'postage_address_status'>): string =>
  (toUpdate(o) ? ADDRESS_TO_UPDATE : o.delivery_message_status === 'Done Postage' ? 'Postage Confirm sent' : 'Not asked yet');

export const itemsCount = (o: Pick<PostageRow, 'items_left'>): string => `${o.items_left.length} item${o.items_left.length === 1 ? '' : 's'}`;
export const shipToPostage = (o: Pick<PostageRow, 'customer_state' | 'postcode'>): string => [o.customer_state, o.postcode].filter(Boolean).join(' ') || '-';

/** The rows a search keeps: SO, reference, customer, phone or item. */
export function searchPostage(rows: readonly PostageRow[], search: string): PostageRow[] {
  const term = search.trim().toLowerCase();
  return rows.filter((o) => [o.so_doc_no, o.so_ref, o.debtor_name, o.phone, ...o.items_left.flatMap((i) => [i.itemCode, i.description])]
    .some((v) => (v ?? '').toLowerCase().includes(term)));
}
