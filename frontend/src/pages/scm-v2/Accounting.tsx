
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { accountingTabFromSearch, type AccountingTab } from './accounting-tabs';
import { movedChargesSearch, movedPnlSearch, reportOfAccountingTab, type ReportItem } from './reports-catalog';
import { ReportShell } from './reports/ReportShell';
import {
  useAccounts,
  type Account,
} from '../../vendor/scm/lib/accounting-queries';
import { AgingReport } from './AgingReport';
import { DataTable, type Column } from '../../components/DataTable';
import { ItemGroupsTab } from './ItemGroups';
import { TrialBalanceTab } from './TrialBalance';
import { StockCloseTab } from './StockClose';
import { CommissionReleaseTab } from './CommissionRelease';
import { BalanceSheetTab } from './Reports';
import { ReceiptsPaymentsTab } from './ReceiptsPayments';
import { PaymentCorrectionsTab } from './PaymentCorrectionsTab';
import { CollectionTab } from './CollectionReport';
import { EventCostsTab } from './EventCosts';
import { EventCommissionTab } from './EventCommission';
import { ProductProfitTab } from './ProductProfit';
import { OrderCostsTab } from './OrderCosts';
import { ProductChangesTab, ProductChangesSummaryTab } from './ProductChanges';
import { SoBacklogCoverTab } from './SoBacklogCover';
import { LogisticsCostTab } from './LogisticsCost';
import { DepartmentPnlTab } from './DepartmentPnl';
import { PnlSideBySideTab } from './PnlSideBySide';
import { byText } from '../../vendor/scm/lib/sort-options';
import styles from './Suppliers.module.css';
import { GeneralLedger } from './GeneralLedger';
import { JournalTab } from './JournalEntries';
import { SelfCheckTab } from './SelfCheck';
import { AccountingHeader } from './books/AccountingHeader';
import { humaniseStatusKey } from '../../../../shared/src/vendor/scm/lib/status-pill';
import { DateField } from "../../vendor/scm/components/DateField";


type Tab = AccountingTab;

const OWN_HEADER: ReadonlySet<Tab> = new Set<Tab>(['je', 'gl', 'check', 'close', 'commrel']);

/** An old link to the Overall P&L (gone, owner 2026-12-04) or its Performance view lands where
 *  movedPnlSearch says, one to Merchant charges (now Collection & merchant's By bank view, owner
 *  2026-12-07) where movedChargesSearch says, the rest of the address kept. */
export const Accounting = () => {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const moved = movedPnlSearch(params) ?? movedChargesSearch(params);
  if (!moved) return <AccountingTabs />;
  return <Navigate to={{ pathname, search: `?${moved.toString()}` }} replace />;
};

const AccountingTabs = () => {
  /* THE TAB THE URL NAMES (docs/bugs/0824). The Finance sidebar deep-links
     every tab (/scm/accounting?tab=bs …) and is the ONE way between them
     (owner 2026-09-12: 只靠侧栏就好，不然太乱了 — the strip of sixteen buttons
     that used to sit here repeated the sidebar's three groups; docs/bugs/0841).
     The page opens on the tab asked for, follows a sidebar click made while it
     is already open, and names the tab in its title. A name the page does not
     know falls back to the journal. */
  const [params] = useSearchParams();
  const wanted = accountingTabFromSearch(params.get('tab'));
  const [tab, setTabState] = useState<Tab>(wanted ?? 'je');
  useEffect(() => {
    if (wanted && wanted !== tab) setTabState(wanted);
  }, [wanted, tab]);

  const report = reportOfAccountingTab(tab, params.get('in') === 'reports');

  return (
    <AccountingFrame tab={tab} report={report}>
      {tab === 'coa'   && <CoaTab />}
      {tab === 'groups' && <ItemGroupsTab />}
      {tab === 'je'    && <JeTab />}
      {tab === 'gl'    && <GlTab />}
      {tab === 'tb'    && <TrialBalanceTab />}
      {tab === 'close' && <StockCloseTab />}
      {tab === 'commrel' && <CommissionReleaseTab />}
      {tab === 'bs'    && <BalanceSheetTab />}
      {tab === 'rp'    && <ReceiptsPaymentsTab />}
      {/* The formal debtor and creditor aging (owner 2026-10-02, B4: it replaces
          the old lists under the same names). */}
      {tab === 'ar'    && <AgingReport side="ar" />}
      {tab === 'ap'    && <AgingReport side="ap" />}
      {tab === 'check' && <SelfCheckTab />}
      {tab === 'corrections' && <PaymentCorrectionsTab />}
      {tab === 'collection' && <CollectionTab />}
      {tab === 'events' && <EventCostsTab />}
      {tab === 'commission' && <EventCommissionTab />}
      {tab === 'products' && <ProductProfitTab />}
      {tab === 'ordercosts' && <OrderCostsTab />}
      {tab === 'changes' && <ProductChangesTab />}
      {tab === 'changesum' && <ProductChangesSummaryTab />}
      {tab === 'sotodo' && <SoBacklogCoverTab />}
      {/* Logistics cost by DO, an entry of its own (owner 2026-11-25: 现有的logistics by DO的放side bar 先). */}
      {tab === 'logistics' && <LogisticsCostTab departmentPicker={null} />}
      {tab === 'departments' && <DepartmentPnlTab />}
      {tab === 'pnlviews' && <PnlSideBySideTab />}
    </AccountingFrame>
  );
};

const AccountingFrame = ({ tab, report, children }: { tab: Tab; report: ReportItem | null; children: ReactNode }) => (
  report
    ? <ReportShell report={report.id} ownHeader={OWN_HEADER.has(tab)}>{children}</ReportShell>
    : (
      <div className="space-y-4">
        {!OWN_HEADER.has(tab) && <AccountingHeader tab={tab} />}
        {children}
      </div>
    )
);

const ACCOUNT_TYPE_ORDER = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];

const CoaTab = () => {
  const q = useAccounts();
  const [showInactive, setShowInactive] = useState(false);

  const all = useMemo(() => q.data?.accounts ?? [], [q.data]);
  const parents = useMemo(() => new Set(all.map((a) => a.parent_code).filter(Boolean) as string[]), [all]);
  const rows = useMemo(() => {
    const rank = (t: string) => {
      const i = ACCOUNT_TYPE_ORDER.indexOf(t);
      return i === -1 ? ACCOUNT_TYPE_ORDER.length : i;
    };
    return all
      .filter((a) => showInactive || a.is_active)
      .sort((a, b) => rank(a.account_type) - rank(b.account_type) || byText(a.account_code, b.account_code));
  }, [all, showInactive]);

  return (
    <div className="space-y-3">
      <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
        {/* This tab is the ACTIVE company's ledger view. The chart is
            MAINTAINED in one place only — the union page with the per-company
            ticks (the owner, 2026-09-03: 照理说应该维护 overall chart of
            account 罢了). Adding here used to create the row in whichever
            company you happened to be standing in; that door is closed. */}
        <Link to="/scm/chart-of-accounts" style={{ fontSize: 'var(--fs-13)', fontWeight: 600, color: 'var(--c-orange)' }}>
          Maintain the chart (all companies) →
        </Link>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--fs-13)' }}>
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Show deactivated (legacy codes)
        </label>
      </div>

      <DataTable<Account>
        tableId="accounting-coa"
        layoutFamily="accounting-coa"
        exportName="chart-of-accounts"
        rows={q.isLoading ? null : rows}
        loading={q.isLoading}
        emptyLabel="No accounts."
        getRowKey={(r) => r.account_code}
        groupBy={{ key: 'type' }}
        columns={[
          { key: 'type', label: 'Type', width: '110px', defaultHidden: true, getValue: (r) => r.account_type, render: (r) => humaniseStatusKey(r.account_type) },
          {
            key: 'code', label: 'Code', width: '130px', getValue: (r) => r.account_code,
            render: (r) => (
              <span className={styles.codeChip} style={parents.has(r.account_code) ? { fontWeight: 700 } : undefined}>
                {r.account_code}
              </span>
            ),
          },
          {
            key: 'name', label: 'Name',
            getValue: (r) => r.account_name,
            /* 父子 account 不是很明显 (the owner, 2026-09-03, this very table
               in hand): headers now carry WEIGHT like the union page's —
               bold, tagged — and children step in behind a tree glyph
               instead of a barely-there 18px. */
            render: (r) => (
              parents.has(r.account_code)
                ? (
                  <span style={{ fontWeight: 700 }}>
                    {r.account_name}
                    <span style={{ marginLeft: 6, fontSize: 'var(--fs-11)', fontWeight: 400, color: 'var(--c-ink-soft, #666)' }}>header</span>
                  </span>
                )
                : r.parent_code
                  ? (
                    <span style={{ paddingLeft: 26, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span aria-hidden style={{ color: 'var(--c-ink-soft, #999)' }}>└</span>
                      {r.account_name}
                    </span>
                  )
                  : <span>{r.account_name}</span>
            ),
          },
          {
            key: 'parent', label: 'Parent', width: '120px', getValue: (r) => r.parent_code ?? '',
            render: (r) => r.parent_code
              ? <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--c-ink-soft, #666)' }}>{r.parent_code}</span>
              : '—',
          },
          {
            key: 'kind', label: 'Posting', width: '110px',
            getValue: (r) => (parents.has(r.account_code) ? 'HEADER' : 'POSTABLE'),
            render: (r) => parents.has(r.account_code)
              ? <span className={`${styles.statusPill} ${styles.statusInactive}`}>HEADER</span>
              : <span style={{ fontSize: 'var(--fs-12)', color: 'var(--c-ink-soft, #666)' }}>postable</span>,
          },
          {
            key: 'status', label: 'Status', width: '110px',
            getValue: (r) => (r.is_active ? 'ACTIVE' : 'INACTIVE'),
            render: (r) => (
              <span className={`${styles.statusPill} ${r.is_active ? styles.statusActive : styles.statusInactive}`}>
                {r.is_active ? 'Active' : 'Inactive'}
              </span>
            ),
          },
        ] satisfies Column<Account>[]}
      />
    </div>
  );
};


/* The Journal page grouped per entry — the AutoCount way (docs/bugs/0935).
   Its filters live in the URL; the entry card and the draft form ride with it. */
const JeTab = () => <JournalTab />;

/* The General Ledger the AutoCount way — per-account blocks, BALANCE B/F, a
   running balance, the journal's references (docs/bugs/0924). Its filters
   live in the URL, so a figure on a statement opens it on that account. */
const GlTab = () => <GeneralLedger />;
