// ----------------------------------------------------------------------------
// OPEX ▸ Commission — what each salesperson sold, and what it pays them.
//
// Every PAYOUT figure is computed SERVER-SIDE by the one commission engine
// (Houzs scm/shared/hr-commission.ts) over the Sales Orders the POS itself
// wrote. Nothing here re-derives a payout: this component formats and arranges.
// A second implementation of that arithmetic is how a report and a payslip stop
// agreeing.
//
// The REVENUE half — Products / Service / KPI item / Total, the four Loo named
// on 2026-08-31 — is folded in the POS from the SO headers for the same range
// (lib/commission-revenue.ts), because the engine does not report it and he
// asked for this to stay POS-side. It is built AROUND the engine's own figure,
// never over it: `Products` IS `personalGoodsCenti`, so the number under the
// percentage is always the number the percentage ran on. The other two are
// derived from it and are dropped, loudly, if they fail to reconcile.
//
// TWO STATES A RANGE CAN BE IN, and the difference matters:
//   · OPEN   — recomputed live from TODAY's rates on every load. Edit a rate and
//              this range's figures move.
//   · CLOSED — frozen. The rows are served from the snapshot taken at close, so
//              a later rate edit cannot rewrite a payout somebody has approved.
// The banner says which, because "why did last month change?" is otherwise
// unanswerable.
// ----------------------------------------------------------------------------

import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle, ChevronDown, ChevronRight, Lock, LockOpen, RefreshCw,
} from 'lucide-react';
import { fmtDate } from '@2990s/shared';
import {
  lockRangeError, payoutPeriodContaining, unlockRangeError, type CarriedChange,
} from '@2990s/shared/hr-commission-carry';
import { useClosePayout, useReopenPayout, type PayoutPeriod } from '../../lib/commission-api';
import {
  useCommissionReport, type CommissionReport, type CommissionReportRow,
} from '../../lib/commission-engine';
import { snapshotReport, snapshotRows, storedSplit } from '../../lib/commission-snapshot';
import { useCommissionRevenue } from '../../lib/commission-revenue-queries';
import { splitForRow, type RevenueSplit, type SalespersonRevenue } from '../../lib/commission-revenue';
import { hrErrorMessage } from '../../lib/hr-wire';
import { fmtBps, fmtSen } from '../../lib/commission-format';
import type { CommissionOrderRow } from '../../lib/commission-order-rows';
import { commissionOrderHref } from '../../lib/commission-order-link';
import { SummaryCard } from './SummaryCard';
import styles from './Opex.module.css';

/** The payout period (16th to 15th, owner 2026-12-09) today falls in.
 *  Derived from the MY-shifted clock so a report opened at 1 a.m. on the 16th
 *  in UTC+8 does not default to the period before. */
const currentPayoutPeriod = (): { from: string; to: string } =>
  payoutPeriodContaining(new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10));

/** What a row's Products would be without the changes carried from a lock:
 *  the figure this period's own orders reconcile with. */
const ownProductsCenti = (r: CommissionReportRow): number =>
  r.carried ? r.personalGoodsCenti - (r.carried.goodsCenti - r.carried.excludedCenti) : r.personalGoodsCenti;

export interface CommissionTotals {
  /* revenue — what was sold, by this period's own orders */
  productsCenti: number;
  /** v5 — product sales the percentage is ALSO paid on this period because an
   *  order of a closed period changed after its close. Not sold this period, so
   *  kept out of the revenue card's parts, which add up to Total revenue. */
  carriedCenti: number;
  serviceCenti: number;
  kpiRevenueCenti: number;
  totalRevenueCenti: number;
  /* False as soon as ONE person's figure is missing: a column that is the sum of
     some-but-not-all rows is worse than no column. Split in two because the two
     halves fail INDEPENDENTLY — a caller who may not see the per-category
     columns still gets every order's total, so Total revenue survives while
     Service and KPI item do not. */
  splitComplete: boolean;
  totalComplete: boolean;
  /* payout — what is paid */
  commissionCenti: number;
  overrideCenti: number;
  kpiEarnedCenti: number;
  payoutCenti: number;
  people: number;
  mismatches: number;
}

/** The period on screen, as the page shows it, for a host page's own controls
 *  (the ERP's Excel and PDF export, owner 2026-12-15). The POS passes none. */
export interface CommissionTabView {
  /** A closed period's stored rows, else today's calculation. */
  report: CommissionReport;
  closed: PayoutPeriod | null;
  /** Per salesperson (staff id): the Service / KPI item / Total columns. */
  splits: ReadonlyMap<string, RevenueSplit>;
  totals: CommissionTotals;
  /** The split is still loading, so its columns are not final yet. */
  revenueLoading: boolean;
}

const NO_SALES: SalespersonRevenue = { totalCenti: 0, goodsCenti: 0, goodsKnown: true, orders: 0 };

const sumReport = (
  report: CommissionReport,
  splits: Map<string, RevenueSplit>,
): CommissionTotals => {
  const t: CommissionTotals = {
    productsCenti: 0, carriedCenti: 0, serviceCenti: 0, kpiRevenueCenti: 0, totalRevenueCenti: 0,
    splitComplete: true, totalComplete: true,
    commissionCenti: 0, overrideCenti: 0, kpiEarnedCenti: 0, payoutCenti: 0, people: 0, mismatches: 0,
  };
  for (const s of report.showrooms) {
    for (const r of s.rows) {
      t.productsCenti += ownProductsCenti(r);
      t.carriedCenti += r.personalGoodsCenti - ownProductsCenti(r);
      t.commissionCenti += r.personalCommissionCenti;
      t.overrideCenti += r.overrideCommissionCenti;
      t.kpiEarnedCenti += r.itemKpiCenti;
      t.payoutCenti += r.totalCenti;
      t.people += 1;

      const sp = splits.get(r.staffId);
      if (sp && sp.serviceCenti !== null && sp.kpiCenti !== null) {
        t.serviceCenti += sp.serviceCenti;
        t.kpiRevenueCenti += sp.kpiCenti;
      } else {
        t.splitComplete = false;
      }
      if (sp && sp.totalCenti !== null) t.totalRevenueCenti += sp.totalCenti;
      else t.totalComplete = false;
      if (sp?.mismatch) t.mismatches += 1;
    }
  }
  return t;
};

export const CommissionTab = ({ canManage, toolbar }: {
  canManage: boolean;
  toolbar?: (view: CommissionTabView) => ReactNode;
}) => {
  const [draft, setDraft] = useState(currentPayoutPeriod);
  /* The APPLIED range, not the live fields: the query key is the gate, and a
     multi-table payroll read must not re-run on every keystroke. */
  const [applied, setApplied] = useState(currentPayoutPeriod);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  const { report: live, closed, locked, isLoading, error } = useCommissionReport(applied.from, applied.to);
  /* A closed period shows what was approved, not today's recalculation: after
     the lock a change to its orders is paid in the next period, so showing it
     here as well would look like paying it twice. */
  const data = useMemo(
    () => (closed && live ? snapshotReport(closed, live.config) : live),
    [closed, live],
  );
  /* The revenue fold runs beside the report over the SAME range. It is
     supplementary: if it fails, the payout half still renders in full. */
  const revenue = useCommissionRevenue(applied.from, applied.to);
  const closePayout = useClosePayout();
  const reopenPayout = useReopenPayout();

  /* One split per person, built once. `byStaff` may be absent (still loading, or
     the fold failed) — splitForRow then reports what it can. A closed period
     shows the split stored with its close: its orders may have changed since,
     and today's fold would not match its frozen Products. */
  const splits = useMemo(() => {
    const m = new Map<string, RevenueSplit>();
    if (!data) return m;
    const by: Map<string, SalespersonRevenue> | undefined = revenue.data?.byStaff;
    for (const s of data.showrooms) {
      for (const r of s.rows) {
        const products = ownProductsCenti(r);
        /* Absent from a read fold and paid on nothing: they sold nothing, so
           RM 0, not unknown. As unknown, one listed person with no orders
           blanked the Total revenue card for everyone. */
        const fold = by?.get(r.staffId) ?? (by && products === 0 ? NO_SALES : undefined);
        m.set(r.staffId, closed ? storedSplit(r, products) : splitForRow(products, fold));
      }
    }
    return m;
  }, [data, closed, revenue.data]);

  const totals = useMemo(() => (data ? sumReport(data, splits) : null), [data, splits]);
  const rangeInvalid = draft.from > draft.to;
  const revenueLoading = !closed && (revenue.isLoading || revenue.isFetching);

  /* Locks go in order and only the latest comes undone (v5): each lock's
     record is what the next one compares orders with. */
  const locks = locked?.locks ?? [];
  const closeBlocked = locked ? lockRangeError(locks, applied.from, applied.to) : null;
  const reopenBlocked = closed && locked ? unlockRangeError(locks, applied.from, applied.to) : null;

  const runClose = async () => {
    setActionError(null);
    try {
      if (!live) return;
      /* The rows are sent WITH the close: commission is computed here, so what
         is frozen is a record of what the approver was looking at. Sending a
         bare range would leave the server to recompute from inputs it cannot
         read. `orders` is what each order put into this payout: the next
         period pays any later change against it. */
      await closePayout.mutateAsync({
        from: applied.from, to: applied.to,
        totalCenti: live.totalCenti,
        rows: snapshotRows(live, splits),
        orders: live.baselines,
      });
    } catch (e) {
      setActionError(hrErrorMessage(e));
    }
  };

  const runReopen = async () => {
    setActionError(null);
    /* A reopen needs a stated reason — the server requires one, and it is what
       later explains why an approved figure was allowed to move. */
    const reason = window.prompt(
      'Reopening a closed period lets its figures change again. Why is it being reopened?',
    );
    if (!reason || !reason.trim()) return;
    try {
      await reopenPayout.mutateAsync({ from: applied.from, to: applied.to, reason: reason.trim() });
    } catch (e) {
      setActionError(hrErrorMessage(e));
    }
  };

  return (
    <div className={styles.stack}>
      {/* ── range picker ───────────────────────────────────────────────── */}
      <div className={styles.card}>
        <div className={styles.fieldGrid}>
          <label className={styles.field}>
            <span className={styles.label}>From (SO date)</span>
            <input
              type="date"
              value={draft.from}
              onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>To (SO date, inclusive)</span>
            <input
              type="date"
              value={draft.to}
              onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
            />
          </label>
          <div className={styles.field}>
            <span className={styles.label}>&nbsp;</span>
            <div className={styles.actions}>
              <button
                type="button"
                className={`${styles.btn} ${styles.btnPrimary}`}
                disabled={rangeInvalid || isLoading}
                onClick={() => { setActionError(null); setApplied(draft); }}
              >
                <RefreshCw size={16} strokeWidth={1.75} />
                {isLoading ? 'Calculating…' : 'Calculate'}
              </button>
            </div>
          </div>
        </div>
        {rangeInvalid && (
          <p className={styles.error}>The From date is after the To date, so the range is empty.</p>
        )}
        <p className={styles.cardHint}>
          Orders are counted by <strong>SO date</strong>. Cancelled, on-hold and draft orders earn
          nothing and are left out of every figure below — which is why these totals do not match
          the My orders cards, where a draft counts as pipeline.
        </p>
      </div>

      {isLoading && <p className={styles.muted}>Loading…</p>}
      {error && <p className={styles.error}>{hrErrorMessage(error)}</p>}
      {actionError && <p className={styles.error}>{actionError}</p>}

      {data && totals && (
        <>
          {/* ── period lock ─────────────────────────────────────────────── */}
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle}>
                {closed ? <Lock size={16} strokeWidth={1.75} /> : <LockOpen size={16} strokeWidth={1.75} />}
                {fmtDate(data.from)} – {fmtDate(data.to)}
              </h2>
              <span className={`${styles.chip} ${closed ? styles.chipLocked : ''}`}>
                {closed ? `Closed · revision ${closed.revision}` : 'Open · recalculates live'}
              </span>
            </div>
            {toolbar && (
              <div className={styles.actions}>
                {toolbar({ report: data, closed, splits, totals, revenueLoading })}
              </div>
            )}
            <p className={styles.cardHint}>
              {closed ? (
                <>
                  These figures are frozen as they stood when the period was closed
                  {closed.closedByName ? ` by ${closed.closedByName}` : ''}
                  {closed.closedAt ? ` on ${fmtDate(closed.closedAt)}` : ''}. Changing a rate
                  now will not move them, and a change to one of its orders after the close is paid
                  in the next open period instead.
                </>
              ) : (
                <>
                  This period is open, so it is recalculated from the current rates every time it is
                  loaded — editing a rate in Setup will change these figures. Close the period once
                  the payout is approved: from then on, a change to one of its orders is paid in the
                  next period.
                </>
              )}
            </p>
            {canManage && !closed && closeBlocked && (
              <p className={styles.cardHint}>This period cannot be closed yet: {closeBlocked}.</p>
            )}
            {canManage && closed && reopenBlocked && (
              <p className={styles.cardHint}>This period cannot be reopened: {reopenBlocked}.</p>
            )}
            {canManage && (
              <div className={styles.actions}>
                {closed ? (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={reopenPayout.isPending || !!reopenBlocked}
                    onClick={() => void runReopen()}
                  >
                    <LockOpen size={16} strokeWidth={1.75} /> Reopen period
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={closePayout.isPending || revenueLoading || totals.people === 0 || !!closeBlocked}
                    onClick={() => void runClose()}
                  >
                    <Lock size={16} strokeWidth={1.75} /> Close period
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Everything the engine could not read, said out loud. It reports a
              reason rather than shading a figure, so each of these is a
              sentence a person can act on — an unresolved fabric add-on, a
              range too wide to read, a chain mode with no ladder. */}
          {data.warnings.map((w) => (
            <p key={w} className={styles.error}>{w}</p>
          ))}

          {data.carry && <CarryCard carry={data.carry} report={data} closed={!!closed} />}

          {/* Two part-to-whole cards, not eight equal tiles (Loo 2026-08-31:
              "太千篇一律，没有层次感了"). Each carries its total as the
              headline and the parts underneath, so the arithmetic that relates
              them is visible instead of implied. */}
          <div className={styles.summaryRow}>
            <SummaryCard
              eyebrow="Revenue — what was sold"
              headlineLabel="Total revenue"
              headlineCenti={totals.totalComplete ? totals.totalRevenueCenti : null}
              headlineHint="products + service + KPI items"
              loading={revenueLoading}
              parts={[
                {
                  label: 'Products sales revenue', tone: 'a',
                  centi: totals.productsCenti,
                  hint: totals.carriedCenti === 0
                    ? 'the base commission is paid on'
                    : `the base commission is paid on, with ${signedSen(totals.carriedCenti)} changed after a close`,
                },
                {
                  label: 'Service sales revenue', tone: 'b',
                  centi: totals.splitComplete ? totals.serviceCenti : null,
                  hint: 'delivery + service lines · earns no commission',
                },
                {
                  label: 'KPI item sales revenue', tone: 'c',
                  centi: totals.splitComplete ? totals.kpiRevenueCenti : null,
                  hint: 'paid as a fixed amount, not a %',
                },
              ]}
            />

            <SummaryCard
              eyebrow="Commission — what it pays"
              headlineLabel="Total payout"
              headlineCenti={totals.payoutCenti}
              headlineHint={`${totals.people} ${totals.people === 1 ? 'salesperson' : 'salespeople'}`}
              emphasis
              parts={[
                {
                  label: 'Revenue commission', tone: 'a',
                  centi: totals.commissionCenti,
                  hint: 'tiered % of product sales',
                },
                {
                  label: 'Manager override', tone: 'b',
                  centi: totals.overrideCenti,
                  hint: data.config.overrideMode === 'chain' ? 'reporting chain' : 'whole showroom',
                },
                {
                  label: 'KPI items earned', tone: 'c',
                  centi: totals.kpiEarnedCenti,
                  hint: 'fixed amounts, not a %',
                },
              ]}
            />
          </div>

          {/* The revenue half is folded in the POS from a SECOND query, so it can
              disagree with the engine's own order set. It is never allowed to do
              so quietly — see lib/commission-revenue.ts. */}
          {!closed && revenue.error && (
            <p className={styles.error}>
              The revenue split could not be loaded ({hrErrorMessage(revenue.error)}). Every
              commission figure below is unaffected — those come from the server.
            </p>
          )}
          {!revenueLoading && totals.mismatches > 0 && (
            <p className={styles.error}>
              <strong>Revenue split unavailable for {totals.mismatches} of {totals.people}.</strong>{' '}
              Their sales orders do not reconcile with what the commission engine counted — usually
              because this account can only see part of the sales book. Commission, override and KPI
              amounts are unaffected: those are the server&rsquo;s own figures. Ask an account with
              full sales visibility to read the revenue split.
            </p>
          )}
          {!closed && revenue.data?.truncated && (
            <p className={styles.error}>
              This range holds more orders than the revenue split can read in one go, so the revenue
              figures are incomplete. Narrow the range — a payout period is normally one month.
            </p>
          )}

          {/* ── per showroom ────────────────────────────────────────────── */}
          {data.showrooms.length === 0 && (
            <div className={styles.card}>
              <p className={styles.muted}>
                — No salesperson is on the commission scheme yet.
              </p>
              <p className={styles.cardHint}>
                A person earns nothing here until they are added under
                <strong> Setup ▸ Salespeople</strong>. Their orders are also left out of their
                showroom&rsquo;s total, so register everyone who should earn before reading a period.
              </p>
            </div>
          )}

          {data.showrooms.map((sr) => (
            <div key={sr.showroomId} className={styles.card}>
              <div className={styles.showroomHead}>
                <h2 className={styles.showroomName}>{sr.showroomName}</h2>
                <span className={styles.showroomMeta}>
                  Group sales <strong>{fmtSen(sr.showroomGoodsCenti)}</strong>
                  {' '}of target {fmtSen(sr.targetCenti)}
                  <span className={`${styles.chip} ${sr.showroomKpiHit ? styles.chipHit : styles.chipOff}`}>
                    {sr.showroomKpiHit ? 'Group target reached' : 'Group target not reached'}
                  </span>
                </span>
              </div>

              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    {/* Grouped header: the four revenue columns and the four
                        payout columns answer different questions, and "KPI item"
                        appears in both — as revenue on one side, as the fixed
                        amount earned on the other. */}
                    <tr>
                      <th colSpan={2} />
                      <th className={styles.groupHead} colSpan={4}>Revenue — sold</th>
                      <th className={`${styles.groupHead} ${styles.groupStart}`} colSpan={5}>
                        Commission — paid
                      </th>
                    </tr>
                    <tr>
                      <th>Salesperson</th>
                      <th>Level</th>
                      <th className={styles.num}>Products</th>
                      <th className={styles.num}>Service</th>
                      <th className={styles.num}>KPI item</th>
                      <th className={styles.num}>Total</th>
                      <th className={`${styles.num} ${styles.groupStart}`}>Rate</th>
                      <th className={styles.num}>Revenue comm.</th>
                      <th className={styles.num}>Override</th>
                      <th className={styles.num}>KPI earned</th>
                      <th className={styles.num}>Total pay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sr.rows.map((r) => (
                      <PersonRows
                        key={r.staffId}
                        row={r}
                        split={splits.get(r.staffId)}
                        revenueLoading={revenueLoading}
                        expanded={!!open[r.staffId]}
                        onToggle={() => setOpen((o) => ({ ...o, [r.staffId]: !o[r.staffId] }))}
                      />
                    ))}
                    {sr.rows.length === 0 && (
                      <tr className={styles.rowMuted}>
                        <td colSpan={11}>— Nobody on the scheme is assigned to this showroom.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          {/* What the numbers mean. Stated on the screen rather than in a
              handover note, because the single most expensive question about a
              commission report is "does this figure include the fabric
              upgrade?" */}
          <p className={styles.notice}>
            <span className={styles.noticeTitle}>
              <AlertTriangle size={14} strokeWidth={1.75} /> How the revenue is split
            </span>
            <br />
            <strong>Products</strong> is what the percentage is paid on. It excludes delivery and
            every service line, and it excludes the add-on amount of anything that earned a KPI item
            — a flagged fabric upgrade pays its fixed amount <em>instead of</em> a percentage, never
            both. <strong>Service</strong> is delivery plus every service line, and earns no
            commission. <strong>KPI item</strong> is the revenue those flags removed; the fixed
            amounts it earns are in the <strong>KPI earned</strong> column. The three add up to
            <strong> Total revenue</strong>, except where Products says <em>after a close</em>: that
            part is a change to an order of a closed period, paid on here but not sold this period.
            <br />
            Products, rate, commission, override and KPI earned come from the commission engine.
            Service, KPI item and Total are folded here in the POS from the same orders, and are
            hidden rather than shown if they fail to reconcile with it.
          </p>
        </>
      )}
    </div>
  );
};

/** One salesperson: the figures row, plus the breakdown when expanded. */
const PersonRows = ({
  row, split, revenueLoading, expanded, onToggle,
}: {
  row: CommissionReportRow;
  split: RevenueSplit | undefined;
  revenueLoading: boolean;
  expanded: boolean;
  onToggle: () => void;
}) => {
  const hasDetail = row.orders.length > 0 || row.kpiDetail.length > 0 || (row.overrideDetail?.length ?? 0) > 0;
  /* "…" while the fold is in flight, "—" when it genuinely cannot be derived.
     A payroll screen must not show the two as the same thing. */
  const money = (v: number | null | undefined) =>
    revenueLoading ? '…' : v === null || v === undefined ? '—' : fmtSen(v);

  return (
    <>
      <tr>
        <td>
          {hasDetail ? (
            <button type="button" className={styles.iconBtn} onClick={onToggle} aria-expanded={expanded}>
              {expanded
                ? <ChevronDown size={16} strokeWidth={1.75} />
                : <ChevronRight size={16} strokeWidth={1.75} />}
            </button>
          ) : null}
          {row.staffName || <span className={styles.code}>{row.staffId}</span>}
          {split?.mismatch && !revenueLoading && (
            <> <span className={styles.chip} title="Sales orders do not reconcile with the engine">
              revenue n/a
            </span></>
          )}
          {!row.countsTowardGroup && (
            <> <span className={`${styles.chip} ${styles.chipOff}`} title="Their sales are left out of the group total">
              not in group sales
            </span></>
          )}
        </td>
        <td>{row.tier === 'manager' ? 'Manager' : 'Sales'}</td>

        <td className={styles.num}>
          {fmtSen(row.personalGoodsCenti)}
          {/* Paid here because an order of a closed period changed after its
              close — listed in "Changes since the last close". */}
          {row.carried && row.carried.goodsCenti - row.carried.excludedCenti !== 0 && (
            <span className={styles.tileHint}>
              {' '}· incl. {signedSen(row.carried.goodsCenti - row.carried.excludedCenti)} after a close
            </span>
          )}
        </td>
        <td className={styles.num}>{money(split?.serviceCenti)}</td>
        <td className={styles.num}>{money(split?.kpiCenti)}</td>
        <td className={styles.num}>{money(split?.totalCenti)}</td>

        <td className={`${styles.num} ${styles.groupStart}`}>{fmtBps(row.personalRateBps)}</td>
        <td className={styles.num}>{fmtSen(row.personalCommissionCenti)}</td>
        <td className={styles.num}>
          {row.overrideCommissionCenti === 0 && row.tier !== 'manager'
            ? '—'
            : fmtSen(row.overrideCommissionCenti)}
          {/* A single override rate exists only in showroom mode; in chain mode
              the override is a sum over levels of different rates on different
              bases, so printing a blended one would be a figure nobody can
              reconcile against a payslip. */}
          {row.overrideRateBps !== null && row.overrideRateBps > 0 && (
            <span className={styles.tileHint}> · {fmtBps(row.overrideRateBps)}</span>
          )}
        </td>
        <td className={styles.num}>{row.itemKpiCenti === 0 ? '—' : fmtSen(row.itemKpiCenti)}</td>
        <td className={`${styles.num} ${styles.payCell}`}>{fmtSen(row.totalCenti)}</td>
      </tr>

      {expanded && row.orders.length > 0 && <OrderRows orders={row.orders} />}

      {expanded && (row.kpiDetail.length > 0 || (row.overrideDetail?.length ?? 0) > 0) && (
        <tr>
          <td className={styles.detailCell} colSpan={11}>
            {row.kpiDetail.length > 0 && (
              <ul className={styles.detailList}>
                {row.kpiDetail.map((d) => (
                  <li key={d.label}>
                    <div className={styles.detailItem}>
                      <strong>{d.label}</strong>
                      <span>{d.qty} × {fmtSen(d.bonusCenti)}</span>
                      {/* A quantity tier lifted the amount for EVERY unit
                          (owner 2026-11-15) — say which step, and what the
                          base would have been, or "12 × RM 60" cannot be
                          checked against a rule that says RM 40. */}
                      {d.tier && (
                        <span>
                          more than {d.tier.aboveQty} sold · base {fmtSen(d.tier.baseBonusCenti)}
                        </span>
                      )}
                      <span className={styles.detailAmount}>{fmtSen(d.lineCenti)}</span>
                    </div>
                    {/* WHICH orders earned it. A line reading "12 × RM 50" is
                        not checkable until you can see the twelve (Loo
                        2026-08-31). One order can contribute several units, so
                        these are per-order subtotals, not one row per unit. */}
                    <ul className={styles.detailOrders}>
                      {d.orders.map((o) => (
                        <li key={o.docNo} className={styles.detailItem}>
                          <span className={styles.code}>{o.docNo}</span>
                          <span>{o.qty} × {fmtSen(d.bonusCenti)}</span>
                          <span className={styles.detailAmount}>{fmtSen(o.lineCenti)}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {(row.overrideDetail?.length ?? 0) > 0 && (
              <ul className={styles.detailList}>
                {row.overrideDetail!.map((d) => (
                  <li key={d.level} className={styles.detailItem}>
                    <strong>Level {d.level}</strong>
                    <span>{fmtSen(d.goodsCenti)} × {fmtBps(d.rateBps)}</span>
                    <span className={styles.detailAmount}>{fmtSen(d.commissionCenti)}</span>
                  </li>
                ))}
              </ul>
            )}
          </td>
        </tr>
      )}
    </>
  );
};

/** The orders behind one person's line, one row each in the same columns, and
 *  their total — which equals the line above (owner 2026-12-10: see which
 *  orders the goods come from, as Event Commission does). */
const OrderRows = ({ orders }: { orders: CommissionOrderRow[] }) => {
  const sum = (pick: (o: CommissionOrderRow) => number | null): number | null =>
    orders.some((o) => pick(o) === null) ? null : orders.reduce((s, o) => s + (pick(o) ?? 0), 0);
  const cell = (v: number | null) => (v === null ? '—' : fmtSen(v));
  const totals = {
    products: sum((o) => o.productsCenti),
    service: sum((o) => o.serviceCenti),
    kpiItem: sum((o) => o.kpiItemCenti),
    total: sum((o) => o.totalCenti),
    commission: sum((o) => o.commissionCenti) ?? 0,
    kpiEarned: sum((o) => o.kpiEarnedCenti) ?? 0,
    units: sum((o) => o.kpiUnits) ?? 0,
  };
  return (
    <>
      {orders.map((o) => (
        <tr key={`${o.docNo}:${o.carried ?? 'own'}`} className={styles.orderRow}>
          <td>
            <a className={styles.code} href={commissionOrderHref(o.docNo)} target="_blank" rel="noreferrer">
              {o.docNo}
            </a>
            {o.carried && (
              <> <span className={`${styles.chip} ${styles.chipOff}`} title="A change to an order of a closed period, paid in this one">
                {KIND_LABEL[o.carried]} after a close
              </span></>
            )}
          </td>
          <td>{o.soDate ? fmtDate(o.soDate) : '—'}</td>
          <td className={styles.num}>{fmtSen(o.productsCenti)}</td>
          <td className={styles.num}>{cell(o.serviceCenti)}</td>
          <td className={styles.num}>{fmtSen(o.kpiItemCenti)}</td>
          <td className={styles.num}>{cell(o.totalCenti)}</td>
          <td className={styles.groupStart} />
          <td className={styles.num}>{fmtSen(o.commissionCenti)}</td>
          <td />
          <td className={styles.num}>
            {o.kpiEarnedCenti === 0 ? '—' : fmtSen(o.kpiEarnedCenti)}
            {o.kpiUnits > 0 && <span className={styles.tileHint}> · {o.kpiUnits} {o.kpiUnits === 1 ? 'unit' : 'units'}</span>}
          </td>
          <td className={styles.num}>{fmtSen(o.commissionCenti + o.kpiEarnedCenti)}</td>
        </tr>
      ))}
      <tr className={`${styles.orderRow} ${styles.orderTotal}`}>
        <td colSpan={2}>Total of {orders.length} {orders.length === 1 ? 'order' : 'orders'}</td>
        <td className={styles.num}>{cell(totals.products)}</td>
        <td className={styles.num}>{cell(totals.service)}</td>
        <td className={styles.num}>{cell(totals.kpiItem)}</td>
        <td className={styles.num}>{cell(totals.total)}</td>
        <td className={styles.groupStart} />
        <td className={styles.num}>{fmtSen(totals.commission)}</td>
        <td />
        <td className={styles.num}>
          {totals.kpiEarned === 0 ? '—' : fmtSen(totals.kpiEarned)}
          {totals.units > 0 && <span className={styles.tileHint}> · {totals.units} {totals.units === 1 ? 'unit' : 'units'}</span>}
        </td>
        <td className={styles.num}>{fmtSen(totals.commission + totals.kpiEarned)}</td>
      </tr>
    </>
  );
};

const signedSen = (centi: number): string => `${centi < 0 ? '-' : '+'}${fmtSen(Math.abs(centi))}`;

const KIND_LABEL: Record<CarriedChange['kind'], string> = {
  added: 'Added',
  removed: 'Taken back',
  changed: 'Changed',
};

/** The orders of closed periods that changed after their close, and what each
 *  adds to (or takes from) this period. His pick A, 2026-12-09: a change after
 *  a lock counts as sales of the next open period. On a closed period the same
 *  list is what it paid for earlier periods, so "since the last close" would
 *  read as changes since its OWN close. */
const CarryCard = ({ carry, report, closed }: {
  carry: NonNullable<CommissionReport['carry']>; report: CommissionReport; closed: boolean;
}) => {
  const nameOf = new Map(report.showrooms.flatMap((sr) => sr.rows.map((r) => [r.staffId, r.staffName] as const)));
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>
          {closed ? 'Changes paid from earlier closed periods' : 'Changes since the last close'}
        </h2>
        <span className={styles.chip}>{carry.changes.length} {carry.changes.length === 1 ? 'order' : 'orders'}</span>
      </div>
      <p className={styles.cardHint}>
        {closed ? (
          <>
            These orders belong to periods closed before this one. They changed after that close,
            so the difference was paid, or taken back, in this period at its rates.
          </>
        ) : (
          <>
            These orders belong to periods already closed. They changed after the close, so the
            difference is paid, or taken back, in this period at this period&rsquo;s rates. An order
            whose product sales and salesperson did not change is not re-read.
          </>
        )}
      </p>
      {carry.changes.length === 0 ? (
        <p className={styles.muted}>No order of a closed period has changed since its close.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Order</th>
                <th>Salesperson</th>
                <th>Change</th>
                <th className={styles.num}>Product sales</th>
                <th className={styles.num}>KPI upgrade amount</th>
                <th className={styles.num}>KPI units</th>
              </tr>
            </thead>
            <tbody>
              {carry.changes.map((c) => (
                <tr key={`${c.docNo}:${c.staffId}:${c.kind}`}>
                  <td className={`${styles.code} ${styles.nowrapCell}`}>{c.docNo}</td>
                  <td className={styles.nowrapCell}>{nameOf.get(c.staffId) || <span className={styles.code}>{c.staffId}</span>}</td>
                  <td className={styles.nowrapCell}>{KIND_LABEL[c.kind]}</td>
                  <td className={styles.num}>{c.goodsCenti === 0 ? '—' : signedSen(c.goodsCenti)}</td>
                  <td className={styles.num}>{c.excludedCenti === 0 ? '—' : signedSen(c.excludedCenti)}</td>
                  <td className={styles.num}>
                    {Object.values(c.kpiUnits).reduce((n, q) => n + q, 0) || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
