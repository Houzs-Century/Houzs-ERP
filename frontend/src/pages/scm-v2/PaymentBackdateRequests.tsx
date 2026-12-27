// ----------------------------------------------------------------------------
// PaymentBackdateRequests — the admin inbox for Sales Order payments whose slip
// date is more than 14 days old (owner 2026-09-30: 「balance collection 需要
// request key in 如果是超过14天 from today - 只有 admin 可以看到 request」).
// Only a holder of `scm.payment.backdate` or the approve-only
// `scm.payment.backdate.approve` (Logistic) reaches it (route, sidebar and the
// server all ask those keys). Nobody decides their own request. Approve books the payment; Reject records nothing.
// A click on a row opens it on the right (BackdateRequestQuickView — owner
// 2026-10-07: 「需要右侧打开」); double-clicking a row opens the Sales Order.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { fmtDate, fmtDateTime, fmtMoneySen } from '../../../../shared/src/vendor/shared/format';
import { DataGridCompat, type GridColumn } from '../../components/DataGridCompat';
import { focusFirst } from '../../lib/rowInView';
import { PageHeader } from '../../components/Layout';
import { FilterPills } from '../../components/FilterPills';
import { PAYMENT_METHOD_CODE_TO_VALUE } from '../../vendor/scm/lib/payment-methods';
import { useBackdateDecisions } from '../../vendor/scm/components/BackdateRequestsPanel';
import { useAuth as useHouzsAuth } from '../../auth/AuthContext';
import { backdateStatusLabel, useBackdateInbox, type BackdateRequestRow } from '../../vendor/scm/lib/payment-backdate-queries';
import { BackdateRequestQuickView, backdateMethodLine, backdateRequestOrderPath } from './BackdateRequestQuickView';

const STORAGE_KEY = 'payment-backdate-requests.layout.v1';

const CHIPS = [
  { value: 'open', label: 'Open' },
  { value: 'all', label: 'All' },
] as const;

const methodLabel = (code: string): string =>
  (PAYMENT_METHOD_CODE_TO_VALUE as Record<string, string>)[code] ?? code;

const actionBtn: React.CSSProperties = {
  fontFamily: 'var(--font-button)', fontSize: 'var(--fs-11, 11px)', fontWeight: 700,
  padding: '3px 8px', borderRadius: 'var(--radius-md)', cursor: 'pointer',
  border: '1px solid var(--line-strong)', background: 'var(--c-paper)', color: 'var(--c-ink)',
};

export const PaymentBackdateRequests = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const scope = searchParams.get('scope') === 'all' ? 'all' : 'open';
  const focusId = searchParams.get('request');
  const setScope = (s: string) => {
    const next = new URLSearchParams(searchParams);
    if (s === 'open') next.delete('scope'); else next.set('scope', s);
    setSearchParams(next, { replace: true });
  };

  const q = useBackdateInbox(scope);
  const { run, busy } = useBackdateDecisions();
  const myId = Number(useHouzsAuth().user?.id);
  const [quickId, setQuickId] = useState<string | null>(focusId);
  useEffect(() => { if (focusId) setQuickId(focusId); }, [focusId]);

  const columns = useMemo<GridColumn<BackdateRequestRow>[]>(() => [
    {
      key: 'so', label: 'Sales Order', width: 170, sortable: true,
      accessor: (r) => <span style={{ fontWeight: 700, color: 'var(--c-burnt)', fontVariantNumeric: 'tabular-nums' }}>{r.so_doc_no}</span>,
      searchValue: (r) => r.so_doc_no,
      exportValue: (r) => r.so_doc_no,
      sortFn: (a, b) => a.so_doc_no.localeCompare(b.so_doc_no),
    },
    {
      key: 'paid_at', label: 'Slip Date', width: 120, sortable: true,
      accessor: (r) => fmtDate(r.paid_at),
      searchValue: (r) => r.paid_at,
      sortFn: (a, b) => a.paid_at.localeCompare(b.paid_at),
      filterType: 'date', dateValue: (r) => r.paid_at,
    },
    {
      key: 'amount', label: 'Amount', width: 130, sortable: true, align: 'right',
      accessor: (r) => fmtMoneySen(r.amount_sen),
      exportValue: (r) => Number(r.amount_sen) / 100,
      exportFormat: 'money',
      sortFn: (a, b) => Number(a.amount_sen) - Number(b.amount_sen),
    },
    {
      key: 'method', label: 'Method', width: 150, sortable: true, groupable: true,
      accessor: (r) => backdateMethodLine(r),
      searchValue: (r) => `${methodLabel(r.method)} ${r.merchant_provider ?? ''} ${r.online_type ?? ''}`,
      groupValue: (r) => methodLabel(r.method),
    },
    {
      key: 'requested_by', label: 'Requested by', width: 160, sortable: true, groupable: true,
      accessor: (r) => r.requested_by_name ?? '—',
      searchValue: (r) => r.requested_by_name ?? '',
      sortFn: (a, b) => (a.requested_by_name ?? '').localeCompare(b.requested_by_name ?? ''),
    },
    {
      key: 'reason', label: 'Reason', width: 280, minWidth: 160,
      accessor: (r) => r.reason,
      searchValue: (r) => r.reason,
    },
    {
      key: 'status', label: 'Status', width: 140, sortable: true, groupable: true,
      accessor: (r) => backdateStatusLabel(r.status),
      groupValue: (r) => backdateStatusLabel(r.status),
      sortFn: (a, b) => a.status.localeCompare(b.status),
    },
    {
      key: 'decided', label: 'Decided', width: 220,
      accessor: (r) => (r.decided_at ? `${r.decided_by_name ?? 'someone'} · ${fmtDateTime(r.decided_at)}${r.decision_note ? ` — ${r.decision_note}` : ''}` : '—'),
      searchValue: (r) => `${r.decided_by_name ?? ''} ${r.decision_note ?? ''}`,
    },
    {
      key: 'requested_at', label: 'Requested', width: 160, sortable: true,
      accessor: (r) => fmtDateTime(r.requested_at),
      sortFn: (a, b) => a.requested_at.localeCompare(b.requested_at),
      filterType: 'date', dateValue: (r) => r.requested_at,
    },
    {
      key: 'actions', label: 'Actions', width: 170,
      accessor: (r) => (r.status !== 'REQUESTED' || Number(r.requested_by) === myId ? null : (
        <span style={{ display: 'inline-flex', gap: 6 }} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <button type="button" style={actionBtn} disabled={busy} onClick={() => void run(r, 'approve')}>Approve</button>
          <button type="button" style={actionBtn} disabled={busy} onClick={() => void run(r, 'reject')}>Reject</button>
        </span>
      )),
      exportValue: () => '',
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the action closures read the latest hooks on click; the column set itself is static
  ], [busy, myId]);

  const rows = focusFirst(q.data?.requests ?? [], focusId, (r) => r.id);
  const openCount = rows.filter((r) => r.status === 'REQUESTED').length;
  const quick = quickId ? (rows.find((r) => r.id === quickId) ?? null) : null;

  return (
    <div>
      <PageHeader
        eyebrow="Approval inbox"
        title="Payment Backdate Requests"
        description={q.isLoading ? 'Loading requests…' : `${openCount} waiting`}
        info="Payments whose slip date is more than 14 days old; approving records the payment on its Sales Order."
      />

      <div className="space-y-4">
        {q.isError && (
          <div className="rounded-lg border border-err/40 bg-err/10 px-4 py-2.5 text-[12.5px] text-err">
            <strong className="font-semibold">Failed to load requests.</strong>{' '}
            {q.error.message || 'Something went wrong.'}
          </div>
        )}

        <FilterPills
          options={CHIPS.map((c) => ({ value: c.value, label: c.label, count: c.value === 'open' ? openCount : undefined }))}
          value={scope}
          onChange={(v) => setScope(v)}
        />

        <DataGridCompat<BackdateRequestRow>
          rows={rows}
          columns={columns}
          storageKey={STORAGE_KEY}
          exportName="Payment Backdate Requests"
          rowKey={(r) => r.id}
          searchPlaceholder="Search SO no, requested by, reason…"
          loadedSearchLimit={500}
          groupBanner={false}
          onRowClick={(r) => setQuickId(r.id)}
          onRowDoubleClick={(r) => navigate(backdateRequestOrderPath(r))}
          rowStyle={(r) => ({
            ...(r.status === 'REQUESTED' ? {} : { opacity: 0.6, filter: 'grayscale(0.4)' }),
            ...(r.id === focusId ? { outline: '2px solid var(--c-burnt)', outlineOffset: '-2px' } : {}),
          })}
          isLoading={q.isLoading}
          emptyMessage={scope === 'open' ? 'Nothing is waiting for approval.' : 'No backdate requests yet.'}
        />
      </div>

      <BackdateRequestQuickView row={quick} onClose={() => setQuickId(null)} />
    </div>
  );
};

export default PaymentBackdateRequests;
