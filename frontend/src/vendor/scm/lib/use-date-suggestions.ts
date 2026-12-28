import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { todayIso } from '../../../lib/tableHighlight';
import { authedFetch } from './authed-fetch';
import type { DayRoomResponse } from './delivery-day-room';
import type { PlanningOrder } from './delivery-planning-queries';
import { dayRoomAskFor, suggestDeliveryDates, type DeliverySuggestion } from './suggest-delivery-date';

/** `waitingFor` = what is still missing: the lorry-room facts (or the rest of the board), or the orders of a board part
 *  that failed to load. No date is shown until it is null. */
export type DateSuggestions = {
  byRow: ReadonlyMap<string, DeliverySuggestion>;
  waitingFor: 'room' | 'orders' | null;
};

/** Suggested dates for the whole board. `rows` must be every region's orders, because regions share
 *  lorries; `ready` = every board row is loaded and the suggestions are on screen;
 *  `failed` = part of the board could not load. The room facts are read
 *  once per set of orders, and again when a day is locked or unlocked (the key sits under
 *  'delivery-day-locks'). If that read fails the dates are still suggested, marked as not checked. */
export function useDateSuggestions(rows: readonly PlanningOrder[], ready: boolean, failed: boolean): DateSuggestions {
  const today = todayIso();
  const ask = useMemo(() => (ready ? dayRoomAskFor(rows, today) : null), [rows, ready, today]);
  const docs = useMemo(() => (ask ? [...new Set(ask.soDocNos)].sort() : []), [ask]);
  const facts = useQuery({
    queryKey: ['delivery-day-locks', 'room', ask?.from ?? null, ask?.to ?? null, docs.join(',')],
    enabled: ask != null,
    queryFn: () => authedFetch<DayRoomResponse>('/delivery-zones/day-room', { method: 'POST', body: JSON.stringify({ soDocNos: docs, from: ask?.from, to: ask?.to }) }),
    placeholderData: (prev: DayRoomResponse | undefined) => prev,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const waitingFor = failed ? 'orders' : !ready || (ask != null && facts.data === undefined && !facts.isError) ? 'room' : null;
  const room = facts.data ?? null;
  const byRow = useMemo(() => (waitingFor ? new Map<string, DeliverySuggestion>() : suggestDeliveryDates(rows, today, room)), [waitingFor, rows, today, room]);
  return { byRow, waitingFor };
}
