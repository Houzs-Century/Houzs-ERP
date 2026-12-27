// ----------------------------------------------------------------------------
// The commission CALCULATION, run in the POS.
//
// Loo 2026-08-31: "所有的 commission 机制只会在 POS 这边去算". This is that —
// the one place the two backends meet. Config, salespeople and KPI rules come
// from 2990 (commission-api.ts); the ORDERS and their item lines come from
// Houzs, because that is where every POS sale is written. Neither side can do
// this alone, and the POS holds a session for both.
//
// This file LOADS. The report itself is `@2990s/shared/pos/commission-report`,
// which the AI Connector works its figures out with too (owner 2026-12-25), and
// its arithmetic is `@2990s/shared/hr-commission` — so there is exactly one
// implementation of a payout, tested away from any network.
//
// ── MISSING DATA IS AN ERROR, NOT A ZERO ────────────────────────────────────
// There is no `?? 0` on any money path that could be hiding a failed read. RM 0
// is a legitimate commission (sold nothing); it must never also be how this
// module says "I could not read the rates" or "the KPI rules failed to load".
// Every such case stops the report, or is one of its `warnings`.
// ----------------------------------------------------------------------------

import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  carryRange, changedSinceLock, commissionReport, lineChunksOf, shortRead, type CommissionReport,
} from '@2990s/shared/pos/commission-report';
import { readOrderLines, type CommissionOrder, type OrderLines } from '@2990s/shared/pos/commission-orders';
import type { CommissionKpiItem } from '@2990s/shared/pos/commission-wire';
import { authedFetch } from './apiClient';
import {
  useCommissionConfig, useCommissionKpiItems, useCommissionOverrideLevels,
  useCommissionProfiles, useKpiOrderCredits, useLockedState, usePayoutPeriod, useShowroomTargets,
} from './commission-api';
import { useCommissionRevenue } from './commission-revenue-queries';
import { isLastAnswer } from './last-answer';
import { useMfgCatalog } from './queries';
import { useUpgradePrices } from './upgrade-prices';
import { useKpiTargets } from './kpi-rule-targets-queries';

export { LINES_CHUNK, chunkDocNos, compartmentOf, toLine, type OrderLines } from '@2990s/shared/pos/commission-orders';
export {
  makeUnitContext, type CommissionCarry, type CommissionKpiDetail, type CommissionReport,
  type CommissionReportRow, type CommissionReportShowroom,
} from '@2990s/shared/pos/commission-report';

/** The lines of a chunk of orders (readOrderLines), as the signed-in person. */
export const readLinesChunk = (docNos: string[]): Promise<OrderLines[]> => readOrderLines(authedFetch, docNos);

const useSoLines = (chunks: string[][], enabled: boolean) =>
  useQueries({
    queries: chunks.map((chunk) => ({
      queryKey: ['commission', 'so-lines', chunk],
      enabled,
      // Lines of a past order do not change; a long stale time keeps re-opening
      // the report from re-reading the whole month.
      staleTime: 10 * 60_000,
      queryFn: () => readLinesChunk(chunk),
    })),
  });

/**
 * Compute one period.
 *
 * `isLoading` covers every input including the per-order line reads, so the
 * screen never renders a half-loaded payout that looks complete.
 */
export function useCommissionReport(from: string, to: string) {
  const configQ = useCommissionConfig();
  const profilesQ = useCommissionProfiles();
  const kpiQ = useCommissionKpiItems();
  const levelsQ = useCommissionOverrideLevels();
  const targetsQ = useShowroomTargets();
  const revenueQ = useCommissionRevenue(from, to);
  const closedQ = usePayoutPeriod(from, to);
  const lockedQ = useLockedState();
  const creditsQ = useKpiOrderCredits();

  // The catalogue is already cached by the rest of the POS. A payout waits for today's:
  // the one this device was told the last time is not an answer yet.
  const catalogQ = useMfgCatalog();
  const catalog = isLastAnswer(catalogQ.dataUpdatedAt) ? undefined : catalogQ.data;
  const pricesQ = useUpgradePrices();
  /* What to CALL each rule (EMBRACE, not EM) and whether its refs still exist.
     Display only: it never gates the payout, so it is not in isLoading — a
     report waits for money, not for names, and falls back to the stored label. */
  const targets = useKpiTargets();

  const orders: CommissionOrder[] = useMemo(() => revenueQ.data?.orders ?? [], [revenueQ.data]);

  /* v5 carry: later changes to locked periods' orders, in the one period that
     pays them (carryRange), so only that range re-reads the locked orders. */
  const locked = lockedQ.data ?? null;
  const carry = useMemo(() => carryRange(locked, from), [locked, from]);
  const lockedRevenueQ = useCommissionRevenue(carry?.from ?? '', carry?.to ?? '');
  const baselines = useMemo(
    () => new Map((carry && locked ? locked.baselines : []).map((b) => [b.docNo, b])),
    [carry, locked],
  );
  const lockedOrders: CommissionOrder[] = useMemo(
    () => (carry ? lockedRevenueQ.data?.orders ?? [] : []),
    [carry, lockedRevenueQ.data],
  );
  const changedLocked = useMemo(() => changedSinceLock(lockedOrders, baselines), [lockedOrders, baselines]);

  /* The line pass is only worth its requests when a KPI rule could actually
     fire. With no active rule the bonus is 0 and the exclusion is 0 for every
     unit, so the whole month of item reads is skipped. */
  const activeItems: CommissionKpiItem[] = useMemo(
    () => (kpiQ.data ?? []).filter((k) => k.active),
    [kpiQ.data],
  );
  const lineChunks = useMemo(() => lineChunksOf(orders, changedLocked), [orders, changedLocked]);
  const needLines = activeItems.length > 0 && lineChunks.length > 0;
  const lineQs = useSoLines(lineChunks, needLines);
  const linesLoading = needLines && lineQs.some((q) => q.isLoading || q.isFetching);
  const linesError = lineQs.find((q) => q.error)?.error ?? null;

  const isLoading =
    configQ.isLoading || profilesQ.isLoading || kpiQ.isLoading || levelsQ.isLoading
    || targetsQ.isLoading || revenueQ.isLoading || closedQ.isLoading || lockedQ.isLoading || creditsQ.isLoading
    || (!!carry && lockedRevenueQ.isLoading) || linesLoading
    || (needLines && (pricesQ.isLoading || (!catalog && !catalogQ.error)));

  /* A failed read of ANY input is an error, never a quiet zero: an empty KPI
     rule list and a failed KPI read must not produce the same payout. The lock
     record is an input too: without it the changes since the lock are unknown.
     So is the catalogue: without it no product or category rule fires on a loose
     item, and no Model's own fabric price is found. */
  const error =
    configQ.error ?? profilesQ.error ?? kpiQ.error ?? levelsQ.error ?? targetsQ.error
    ?? revenueQ.error ?? closedQ.error ?? lockedQ.error ?? creditsQ.error
    ?? (carry ? lockedRevenueQ.error : null) ?? linesError
    ?? (needLines ? pricesQ.error ?? (catalog ? null : catalogQ.error) : null)
    ?? shortRead(revenueQ.data, carry ? lockedRevenueQ.data : null);
  const report: CommissionReport | null = useMemo(() => {
    if (isLoading || error) return null;
    const config = configQ.data;
    const profiles = profilesQ.data;
    if (!config || !profiles) return null;
    return commissionReport({
      from, to, config, profiles, activeItems,
      levels: levelsQ.data ?? [],
      targets: targetsQ.data ?? [],
      orders,
      credits: creditsQ.data ?? [],
      locked: carry ? { baselines, orders: lockedOrders, changed: changedLocked } : null,
      lines: new Map(lineQs.flatMap((q) => (q.data ?? []).map((o) => [o.docNo, o.lines] as const))),
      catalog: catalog ?? [],
      prices: pricesQ.data?.prices ?? [],
      naming: targets,
    });
    // lineQs is a new array identity each render; its DATA is what matters, and
    // that changes only when a query resolves — which also flips linesLoading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isLoading, error, configQ.data, profilesQ.data, levelsQ.data, targetsQ.data,
    catalog, pricesQ.data, activeItems, orders, from, to,
    targets.options, targets.ready, carry, lockedOrders, changedLocked, baselines, creditsQ.data,
  ]);

  return { report, closed: closedQ.data ?? null, locked, isLoading, error };
}
