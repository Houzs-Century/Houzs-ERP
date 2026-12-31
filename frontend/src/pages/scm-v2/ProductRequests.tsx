// ----------------------------------------------------------------------------
// ProductRequests — a request for new products or repacks (owner 2026-10-06:
// to request new product / repack product — Application, Model,
// Fabric, Sofa size, Leg size, Special remarks, Delivery location, Expected
// delivery date; 要审批, Purchaser 批; Sales 都能提; 然后这个会连接 purchase
// consignment order. 2026-10-15, 方案 A: a request is a header plus LINES, the
// shape a Purchase Consignment Order has, so dozens of showroom pieces go in
// one request and come out as one PC Order).
//
// One page, two readers:
//   • a salesperson raises a request — each line an existing SKU, or a Model
//     the catalogue does not have yet, in a fabric, seat size and leg size —
//     for a use, delivered where and by when — and watches it move: Requested →
//     Approved → PC Order raised → Closed. A rejected one says why; they fix
//     it and send it again, or withdraw it.
//   • the Purchaser (scm.product_request.approve) sees every request, approves
//     or rejects it as a whole, builds each new-Model line's Model + SKU,
//     raises the Purchase Consignment Order from it (PC Order New,
//     ?fromProductRequest=) — or a Purchase Order (PO New, same parameter;
//     2990-0015) — and closes it. Every rule is the server's; this page only asks.
// ----------------------------------------------------------------------------

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Paperclip, Plus, Trash2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { activeOptions, maintPickerValues } from '@2990s/shared';
import {
  AMENDMENT_STATUS, APPLICATION_LABEL, REQUEST_STATUS, amendLinesText, mayAmend, useDecideProductRequestAmendment, useProductRequestAmendments, type ProductRequestAmendment, REQUEST_TYPE_LABEL, awaitsPurchaser, emptyRequestLine, lineProductText, lineToInput, linesNeedingModel,
  mayClose, mayRaisePco, mayReopen, needsModel, pcoNewFromRequestPath, poNewFromRequestPath, productText, reopenText, requestMatchesSearch, requesterMayChange, specText, totalQty,
  fetchProductRequestFileBlobUrl, useApproveProductRequest, useBulkApproveProductRequests, useCloseProductRequest, useCreateModelFromRequest, useCreateProductRequest, useDeleteProductRequestFile, useLinkSkuToRequestLine,
  useProductRequest, useProductRequestFiles, useProductRequestSupplierOptions, useProductRequests, useRejectProductRequest, useReopenProductRequest, useUpdateProductRequest, useUploadProductRequestFile, useWithdrawProductRequest,
  type ProductRequest, type ProductRequestApplication, type ProductRequestInput, type ProductRequestLine, type ProductRequestLineInput, type ProductRequestType,
} from '../../vendor/scm/lib/product-request-queries';
import { useMfgProducts, useMaintenanceConfig, mfgCategoryLabel } from '../../vendor/scm/lib/mfg-products-queries';
import { useProductCategories } from '../../vendor/scm/lib/product-categories-store';
import { useFabricTrackings, fabricOptionLabel } from '../../vendor/scm/lib/fabric-queries';
import { useWarehouses } from '../../vendor/scm/lib/inventory-queries';
import { sortByNumeric, sortByText } from '../../vendor/scm/lib/sort-options';
import { Modal } from '../../vendor/scm/components/Modal';
import { ProductRequestAmendModal } from './ProductRequestAmendModal';
import { DocFilesCard } from '../../vendor/scm/components/DocFilesCard';
import { fileToBase64, PV_FILE_ACCEPT, type PvFilePayload } from '../../vendor/scm/lib/payment-voucher-queries';
import { docFileMime } from '../../vendor/scm/lib/doc-file-mime';
import { takePickedFiles } from '../../vendor/scm/lib/pick-files';
import { DateField } from '../../vendor/scm/components/DateField';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { useConfirm, usePrompt } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useAuth as useHouzsAuth } from '../../auth/AuthContext';
import { DataTable, type Column } from '../../components/DataTable';
import { PageHeader } from '../../components/Layout';
import { fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import styles from './SalesOrderDetail.module.css';

const soft: React.CSSProperties = { fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' };
const mono: React.CSSProperties = { fontFamily: 'var(--font-mono)' };
const linkBtn: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--c-orange)', textDecoration: 'underline' };
const lineTable: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-12)' };
const th: React.CSSProperties = { fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', textAlign: 'left', padding: '4px 6px', background: 'var(--hz-c-surface-dim)', borderBottom: '2px solid #d6d9d2', whiteSpace: 'nowrap' };
const td: React.CSSProperties = { padding: '4px 6px', borderBottom: '1px solid var(--line, #ece9e2)', verticalAlign: 'top' };

const StatusChip = ({ r }: { r: Pick<ProductRequest, 'status'> }) => (
  <span style={{ fontSize: 'var(--fs-11)', fontWeight: 600, color: REQUEST_STATUS[r.status].tone, whiteSpace: 'nowrap' }}>{REQUEST_STATUS[r.status].label}</span>
);

type Filter = 'all' | 'waiting' | 'approved' | 'issued' | 'closed';
const FILTERS: Array<[Filter, string]> = [['all', 'All'], ['waiting', 'Waiting for the Purchaser'], ['approved', 'Approved'], ['issued', 'Order raised'], ['closed', 'Rejected / withdrawn / closed']];
const inFilter = (r: ProductRequest, f: Filter): boolean => {
  if (f === 'all') return true;
  if (f === 'waiting') return r.status === 'REQUESTED';
  if (f === 'approved') return r.status === 'APPROVED';
  if (f === 'issued') return r.status === 'PCO_ISSUED' || r.status === 'PO_ISSUED';
  return r.status === 'REJECTED' || r.status === 'WITHDRAWN' || r.status === 'CLOSED';
};

const Meta = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div>
    <div style={{ ...soft, textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 'var(--fs-11)' }}>{label}</div>
    <div>{value}</div>
  </div>
);

export const ProductRequests = () => {
  const { user } = useHouzsAuth();
  const me = Number(user?.id);
  const navigate = useNavigate();
  const askConfirm = useConfirm();
  const askPrompt = usePrompt();
  const notify = useNotify();
  const [mineOnly, setMineOnly] = useState(false);
  const listQ = useProductRequests(mineOnly);
  const approver = listQ.data?.approver ?? false;
  const mayRequest = listQ.data?.mayRequest ?? false;
  const [filter, setFilter] = useState<Filter>('all');
  const rows = useMemo(() => listQ.data?.requests ?? [], [listQ.data]);
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const onSearch = (next: string) => setParams((prev) => {
    const p = new URLSearchParams(prev);
    if (next) p.set('q', next); else p.delete('q');
    return p;
  }, { replace: true });
  const visible = useMemo(() => rows.filter((r) => inFilter(r, filter) && requestMatchesSearch(r, search)), [rows, filter, search]);

  const asked = params.get('request');
  const [openId, setOpenId] = useState<string | null>(asked);
  useEffect(() => { if (asked) setOpenId(asked); }, [asked]);
  const detailQ = useProductRequest(openId);
  const detail = detailQ.data?.request ?? null;
  const amendmentsQ = useProductRequestAmendments(openId);
  const [amendFor, setAmendFor] = useState<ProductRequest | null>(null);
  const [form, setForm] = useState<{ mode: 'new' } | { mode: 'edit'; req: ProductRequest } | null>(null);
  const [buildFor, setBuildFor] = useState<{ request: ProductRequest; line: ProductRequestLine; existing: boolean } | null>(null);
  const withdraw = useWithdrawProductRequest();
  const approve = useApproveProductRequest();
  const bulkApprove = useBulkApproveProductRequests();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const pickedRows = useMemo(() => visible.filter((r) => picked.has(r.id) && awaitsPurchaser(r)), [visible, picked]);
  const reject = useRejectProductRequest();
  const close = useCloseProductRequest();
  const reopen = useReopenProductRequest();

  const columns = useMemo<Column<ProductRequest>[]>(() => [
    { key: 'no', label: 'No.', render: (r) => <button type="button" onClick={() => setOpenId(r.id)} style={{ ...linkBtn, ...mono }}>{r.request_no}</button>, getValue: (r) => r.request_no },
    { key: 'date', label: 'Date', render: (r) => fmtDateOrDash(r.created_at), getValue: (r) => r.created_at, exportFormat: 'date' },
    { key: 'type', label: 'Type', render: (r) => REQUEST_TYPE_LABEL[r.request_type], getValue: (r) => REQUEST_TYPE_LABEL[r.request_type] },
    ...(approver ? [{ key: 'by', label: 'Requested by', render: (r: ProductRequest) => r.requested_by_name ?? '—', getValue: (r: ProductRequest) => r.requested_by_name ?? '' }] : []),
    { key: 'product', label: 'Products', render: (r) => <span style={mono}>{productText(r)}</span>, getValue: (r) => r.lines.map(lineProductText).join('; ') },
    { key: 'lines', label: 'Lines', align: 'right', render: (r) => r.lines.length, getValue: (r) => r.lines.length },
    { key: 'qty', label: 'Qty', align: 'right', render: (r) => totalQty(r), getValue: (r) => totalQty(r) },
    { key: 'application', label: 'For', render: (r) => APPLICATION_LABEL[r.application], getValue: (r) => APPLICATION_LABEL[r.application] },
    { key: 'supplier', label: 'Supplier', render: (r) => r.supplier?.name ?? '—', getValue: (r) => r.supplier?.name ?? '' },
    { key: 'where', label: 'Deliver to', render: (r) => r.deliveryLocation?.name ?? '—', getValue: (r) => r.deliveryLocation?.name ?? '' },
    { key: 'when', label: 'Expected', render: (r) => fmtDateOrDash(r.expected_delivery_date), getValue: (r) => r.expected_delivery_date, exportFormat: 'date' },
    { key: 'status', label: 'Status', render: (r) => (
      <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 2 }}>
        <StatusChip r={r} />
        {r.pco && <span style={{ ...soft, ...mono }}>{r.pco.pcNumber}</span>}
        {r.po && <span style={{ ...soft, ...mono }}>{r.po.poNumber}</span>}
      </span>
    ), getValue: (r) => REQUEST_STATUS[r.status].label },
  ], [approver]);

  const mine = (r: ProductRequest) => Number(r.requested_by) === me;
  const mayChange = (r: ProductRequest) => mine(r) && requesterMayChange(r);

  const onWithdraw = async (r: ProductRequest) => {
    const ok = await askConfirm({ title: `Withdraw ${r.request_no}?`, body: 'The Purchaser will not act on it. You can raise a new request later.', confirmLabel: 'Withdraw', danger: true });
    if (!ok) return;
    withdraw.mutate(r.id);
  };
  const onApprove = async (r: ProductRequest) => {
    const pending = linesNeedingModel(r).length;
    const ok = await askConfirm({
      title: `Approve ${r.request_no}?`,
      body: pending === 0
        ? `${r.lines.length} line${r.lines.length === 1 ? '' : 's'}, ${totalQty(r)} pcs — a Purchase Consignment Order can then be raised from it.`
        : `${pending} line${pending === 1 ? '' : 's'} ask${pending === 1 ? 's' : ''} for a Model the catalogue does not have yet — after approving, build the Model and SKU on each of those lines, then raise the Purchase Consignment Order.`,
      confirmLabel: 'Approve',
    });
    if (!ok) return;
    approve.mutate({ id: r.id }, { onSuccess: (res) => { if (res.needsModel) void notify({ title: 'Approved', body: `Build the Model and SKU on ${res.pendingModels} line${res.pendingModels === 1 ? '' : 's'} next — each line has a button for it.` }); } });
  };
  const untick = (done: ProductRequest[]) => setPicked((prev) => {
    const next = new Set(prev);
    for (const r of done) next.delete(r.id);
    return next;
  });
  const onBulkApprove = async () => {
    const list = pickedRows;
    if (!list.length) return;
    const pcs = list.reduce((a, r) => a + totalQty(r), 0);
    const pending = list.reduce((a, r) => a + linesNeedingModel(r).length, 0);
    const ok = await askConfirm({
      title: `Approve ${list.length} request${list.length === 1 ? '' : 's'}?`,
      body: `${list.map((r) => r.request_no).join(', ')} — ${pcs} pcs in all.`
        + (pending > 0 ? ` ${pending} line${pending === 1 ? '' : 's'} ask${pending === 1 ? 's' : ''} for a Model the catalogue does not have yet — build the Model and SKU on each after approving.` : ''),
      confirmLabel: `Approve ${list.length}`,
    });
    if (!ok) return;
    const res = await bulkApprove.mutateAsync(list);
    untick(list.filter((r) => !res.failed.some((f) => f.requestNo === r.request_no)));
    const parts = [`${res.approved.length} of ${list.length} approved.`];
    if (res.pendingModels > 0) parts.push(`Build the Model and SKU on ${res.pendingModels} line${res.pendingModels === 1 ? '' : 's'} next — each line has a button for it.`);
    if (res.failed.length) parts.push(`Not approved: ${res.failed.map((f) => `${f.requestNo} (${f.message})`).join('; ')} — they stay ticked.`);
    void notify({ title: res.failed.length ? 'Some requests were not approved' : 'Approved', body: parts.join(' ') });
  };
  const onBulkReject = async () => {
    const list = pickedRows;
    if (!list.length) return;
    const note = await askPrompt({
      title: `Reject ${list.length} request${list.length === 1 ? '' : 's'}?`,
      body: `${list.map((r) => r.request_no).join(', ')}. Each requester reads the same reason, fixes the request and can send it again.`,
      confirmLabel: `Reject ${list.length}`,
      input: { label: 'Why they are rejected', placeholder: 'e.g. these lines already come in this fabric — pick that SKU', required: true },
    });
    if (!note) return;
    for (const r of list) reject.mutate({ id: r.id, note });
    untick(list);
  };
  const onReject = async (r: ProductRequest) => {
    const note = await askPrompt({
      title: `Reject ${r.request_no}?`,
      body: `${r.requested_by_name ?? 'The requester'} reads your reason, fixes the request and can send it again.`,
      confirmLabel: 'Reject',
      input: { label: 'Why it is rejected', placeholder: 'e.g. line 2: 5530 already comes in this fabric — pick that SKU', required: true },
    });
    if (!note) return;
    reject.mutate({ id: r.id, note });
  };
  const onClose = async (r: ProductRequest) => {
    const ok = await askConfirm({ title: `Close ${r.request_no}?`, body: 'Nothing more will be done on it. The PC Order or Purchase Order, if any, stays as it is.', confirmLabel: 'Close request' });
    if (!ok) return;
    close.mutate({ id: r.id });
  };
  const onReopen = async (r: ProductRequest) => {
    if (await askConfirm({ title: `Reopen ${r.request_no}?`, body: reopenText(r), confirmLabel: 'Reopen request' })) reopen.mutate({ id: r.id });
  };

  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Products" title="Product Requests" />
      <section className={styles.card}>
        <div className={styles.cardHeader} style={{ flexWrap: 'wrap', gap: 'var(--space-3)' }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {FILTERS.map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFilter(key)} aria-pressed={filter === key}
                style={{ padding: '4px 10px', borderRadius: 999, border: '1px solid var(--line)', background: filter === key ? 'var(--c-orange)' : 'transparent', color: filter === key ? '#fff' : 'inherit', fontSize: 'var(--fs-12)', cursor: 'pointer' }}>
                {label}{key === 'waiting' ? ` (${rows.filter(awaitsPurchaser).length})` : ''}
              </button>
            ))}
          </div>
          {approver && (
            <label style={{ ...soft, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} aria-label="Only my requests" />
              only my requests
            </label>
          )}
          <span style={{ flex: 1 }} />
          {approver && pickedRows.length > 0 && (
            <Button variant="primary" size="sm" onClick={() => void onBulkApprove()} disabled={bulkApprove.isPending}>
              {bulkApprove.isPending ? 'Approving…' : `Approve ${pickedRows.length} selected`}
            </Button>
          )}
          {approver && pickedRows.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => void onBulkReject()} disabled={reject.isPending}>
              {`Reject ${pickedRows.length} selected`}
            </Button>
          )}
          {mayRequest && (
            <Button variant="primary" size="sm" onClick={() => setForm({ mode: 'new' })}>
              <Plus size={16} strokeWidth={1.75} /> New request
            </Button>
          )}
        </div>
        <div className={styles.cardBody}>
          <DataTable<ProductRequest>
            tableId="product-requests"
            exportName="product-requests"
            columns={columns}
            rows={listQ.data ? visible : null}
            search={{ value: search, onChange: onSearch, placeholder: 'Search PDR no., status, PCO or PO no.', scope: 'loaded', totalRecords: visible.length, loadedLimit: 500 }}
            resetFilters={{ active: search.trim() !== '', onReset: () => onSearch('') }}
            loading={listQ.isLoading}
            error={listQ.isError ? `The requests could not be loaded — ${listQ.error instanceof Error ? listQ.error.message : 'something went wrong.'}` : null}
            emptyLabel={rows.length > 0 ? (search.trim() ? `No request matches "${search.trim()}" in this view — clear the search or pick another filter.` : 'No request in this view — pick another filter.') : (approver ? 'No product request has been raised yet.' : 'You have not raised a product request yet — New request asks the Purchaser for new products or a repack.')}
            getRowKey={(r) => r.id}
            selection={approver ? {
              selectedIds: picked,
              onToggle: (id) => setPicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }),
              onToggleAll: (keys, allSelected) => setPicked((prev) => { const next = new Set(prev); for (const k of keys) { if (allSelected) next.delete(k); else next.add(k); } return next; }),
              isDisabled: (id) => !visible.some((r) => r.id === id && awaitsPurchaser(r)),
              rowLabel: (r) => r.request_no,
            } : undefined}
            getRowStyle={(r) => (r.status === 'WITHDRAWN' || r.status === 'CLOSED' ? { opacity: 0.55 } : undefined)}
          />
        </div>
      </section>

      {openId && detail && (
        <Modal
          title={`${detail.request_no} · ${productText(detail)}`}
          onClose={() => setOpenId(null)}
          width="min(1080px, 100%)"
          ariaLabel={`Product request ${detail.request_no}`}
          actions={(
            <>
              <StatusChip r={detail} />
              {mayChange(detail) && (
                <Button variant="secondary" size="sm" onClick={() => setForm({ mode: 'edit', req: detail })}>{detail.status === 'REJECTED' ? 'Fix and send again' : 'Edit'}</Button>
              )}
              {mayChange(detail) && (
                <Button variant="ghost" size="sm" onClick={() => void onWithdraw(detail)} disabled={withdraw.isPending}>Withdraw</Button>
              )}
              {approver && awaitsPurchaser(detail) && (
                <Button variant="primary" size="sm" onClick={() => void onApprove(detail)} disabled={approve.isPending}>Approve</Button>
              )}
              {approver && awaitsPurchaser(detail) && (
                <Button variant="ghost" size="sm" onClick={() => void onReject(detail)} disabled={reject.isPending}>Reject…</Button>
              )}
              {approver && mayRaisePco(detail) && (
                <Button variant="primary" size="sm" onClick={() => navigate(pcoNewFromRequestPath(detail.id))}>Raise PC Order</Button>
              )}
              {approver && mayRaisePco(detail) && (
                <Button variant="secondary" size="sm" onClick={() => navigate(poNewFromRequestPath(detail.id))}>Raise PO</Button>
              )}
              {(approver || mine(detail)) && amendmentsQ.data && mayAmend(detail, amendmentsQ.data.amendments) && (
                <Button variant="secondary" size="sm" onClick={() => setAmendFor(detail)}>Amend</Button>
              )}
              {approver && mayClose(detail) && (
                <Button variant="ghost" size="sm" onClick={() => void onClose(detail)} disabled={close.isPending}>Close request</Button>
              )}
              {approver && mayReopen(detail) && (
                <Button variant="secondary" size="sm" onClick={() => void onReopen(detail)} disabled={reopen.isPending}>Reopen request</Button>
              )}
              {detail.pco && (
                <Link to={`/scm/purchase-consignment-orders/${detail.pco.id}`} style={{ fontSize: 'var(--fs-12)', color: 'var(--c-orange)' }}>Open {detail.pco.pcNumber} →</Link>
              )}
              {detail.po && (
                <Link to={`/scm/purchase-orders/${detail.po.id}`} style={{ fontSize: 'var(--fs-12)', color: 'var(--c-orange)' }}>Open {detail.po.poNumber} →</Link>
              )}
            </>
          )}
        >
          {detail.status === 'REJECTED' && detail.decision_note && (
            <div style={{ padding: 'var(--space-3)', borderRadius: 8, background: 'var(--c-cream, #faf8f3)', color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', fontSize: 'var(--fs-13)' }}>
              Rejected by {detail.decided_by ?? 'the Purchaser'}{detail.decided_at ? ` on ${fmtDateOrDash(detail.decided_at)}` : ''}: {detail.decision_note}
            </div>
          )}
          {needsModel(detail) && approver && (
            <div style={{ padding: 'var(--space-3)', borderRadius: 8, background: 'var(--c-cream, #faf8f3)', fontSize: 'var(--fs-13)' }}>
              {linesNeedingModel(detail).length === 1 ? 'One line asks' : `${linesNeedingModel(detail).length} lines ask`} for a Model the catalogue does not have yet. Build the Model and its first SKU on each of those lines (or pick the Existing SKU if it was already imported), then raise the PC Order or Purchase Order — a receive books stock by SKU code.
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-3)', fontSize: 'var(--fs-13)' }}>
            <Meta label="Requested by" value={`${detail.requested_by_name ?? '—'} · ${fmtDateOrDash(detail.created_at)}`} />
            <Meta label="Type" value={REQUEST_TYPE_LABEL[detail.request_type]} />
            <Meta label="Application" value={APPLICATION_LABEL[detail.application]} />
            <Meta label="Delivery location" value={detail.deliveryLocation ? `${detail.deliveryLocation.name} (${detail.deliveryLocation.code})` : '—'} />
            <Meta label="Expected delivery" value={fmtDateOrDash(detail.expected_delivery_date)} />
            <Meta label="Supplier" value={detail.supplier ? `${detail.supplier.name} (${detail.supplier.code})` : '—'} />
            {detail.special_remarks && <Meta label="Special remarks" value={detail.special_remarks} />}
            {detail.status !== 'REJECTED' && detail.decided_by && (
              <Meta label="Decided by" value={`${detail.decided_by}${detail.decided_at ? ` · ${fmtDateOrDash(detail.decided_at)}` : ''}${detail.decision_note ? ` · ${detail.decision_note}` : ''}`} />
            )}
            {detail.po
              ? <Meta label="Purchase Order" value={<>{detail.po.poNumber} <span style={soft}>· {detail.po.status.toLowerCase().replace('_', ' ')}</span></>} />
              : <Meta label="PC Order" value={detail.pco ? <>{detail.pco.pcNumber} <span style={soft}>· {detail.pco.status.toLowerCase().replace('_', ' ')}</span></> : '—'} />}
          </div>
          <LinesTable
            request={detail}
            onBuild={approver && detail.status === 'APPROVED' ? (line, existing) => setBuildFor({ request: detail, line, existing }) : null}
          />
          {(amendmentsQ.data?.amendments.length ?? 0) > 0 && (
            <Amendments amendments={amendmentsQ.data?.amendments ?? []} approver={approver} me={me} />
          )}
          <RequestFiles request={detail} canWrite={approver || mine(detail)} approver={approver} />
        </Modal>
      )}

      {amendFor && <ProductRequestAmendModal request={amendFor} onClose={() => setAmendFor(null)} />}

      {buildFor && (
        <Modal title={`${buildFor.existing ? 'Existing SKU' : 'Create Model + SKU'} — ${buildFor.request.request_no} line ${buildFor.line.line_no}`} onClose={() => setBuildFor(null)} width="min(560px, 100%)"
          ariaLabel={buildFor.existing ? 'Existing SKU' : 'Create Model and SKU'}>
          {buildFor.existing
            ? <LinkSkuForm request={buildFor.request} line={buildFor.line} onDone={() => setBuildFor(null)} onCancel={() => setBuildFor(null)} />
            : <BuildModelForm request={buildFor.request} line={buildFor.line} onDone={() => setBuildFor(null)} onCancel={() => setBuildFor(null)} />}
        </Modal>
      )}

      {form && (
        <Modal title={form.mode === 'new' ? 'New product request' : `Edit ${form.req.request_no}`} onClose={() => setForm(null)} width="min(1180px, 100%)"
          ariaLabel={form.mode === 'new' ? 'New product request' : `Edit ${form.req.request_no}`}>
          <RequestForm initial={form.mode === 'edit' ? form.req : null} onDone={(id) => { setForm(null); setOpenId(id); }} onCancel={() => setForm(null)} />
        </Modal>
      )}
    </div>
  );
};

/* ── The request's files (owner 2026-10-15: 需要可以 attach 文件功能) ──────────
   The same card the payment request's bill uses. A requester attaches to
   their own request and removes while it waits; once the Purchaser has
   decided their files stay (the Purchaser may still remove one); a withdrawn
   or closed request takes no more. */
function RequestFiles({ request, canWrite, approver }: { request: ProductRequest; canWrite: boolean; approver: boolean }) {
  const filesQ = useProductRequestFiles(request.id);
  const upload = useUploadProductRequestFile();
  const remove = useDeleteProductRequestFile();
  return (
    <DocFilesCard
      files={filesQ.data?.files ?? []}
      canWrite={canWrite}
      locked={!approver && !requesterMayChange(request)}
      closed={request.status === 'WITHDRAWN' || request.status === 'CLOSED'}
      lockedNote=" · kept as the Purchaser read them"
      emptyNote="No file yet — attach the supplier's quotation, a photo or a drawing (image or PDF)."
      removeBody="The file leaves this request."
      attachAriaLabel="Attach a file"
      takesOffice={false}
      uploading={upload.isPending}
      removing={remove.isPending}
      onUpload={(file) => upload.mutateAsync({ id: request.id, file })}
      onRemove={(fileId) => remove.mutateAsync({ id: request.id, fileId })}
      openUrl={(fileId) => fetchProductRequestFileBlobUrl(request.id, fileId)}
    />
  );
}

function Amendments({ amendments, approver, me }: { amendments: ProductRequestAmendment[]; approver: boolean; me: number }) {
  const decide = useDecideProductRequestAmendment();
  const askConfirm = useConfirm();
  const askPrompt = usePrompt();
  const notify = useNotify();
  const onApprove = async (a: ProductRequestAmendment) => {
    const ok = await askConfirm({ title: `Approve ${a.amendment_no}?`, body: `The request lines become: ${amendLinesText(a.new_lines)}. A PC Order follows at once; a Purchase Order gets a PO amendment for the PO desk.`, confirmLabel: 'Approve' });
    if (!ok) return;
    decide.mutate({ id: a.id, action: 'approve', note: null }, {
      onSuccess: (res) => { if (res.poAmendmentNo) void notify({ title: 'Approved', body: `${res.poAmendmentNo} is waiting on the PO desk.` }); },
    });
  };
  const onReject = async (a: ProductRequestAmendment) => {
    const note = await askPrompt({ title: `Reject ${a.amendment_no}?`, body: 'The request stays as it is.', confirmLabel: 'Reject', input: { label: 'Why it is rejected', placeholder: 'e.g. the supplier cannot make 3 by then', required: true } });
    if (!note) return;
    decide.mutate({ id: a.id, action: 'reject', note });
  };
  const onWithdraw = async (a: ProductRequestAmendment) => {
    const ok = await askConfirm({ title: `Withdraw ${a.amendment_no}?`, body: 'The request stays as it is.', confirmLabel: 'Withdraw', danger: true });
    if (!ok) return;
    decide.mutate({ id: a.id, action: 'withdraw', note: null });
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }} aria-label="Amendments">
      <div style={{ ...soft, textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 'var(--fs-11)' }}>Amendments</div>
      {amendments.map((a) => (
        <div key={a.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 8, fontSize: 'var(--fs-13)', padding: '6px 0', borderBottom: '1px solid var(--line, #ece9e2)' }}>
          <span style={mono}>{a.amendment_no}</span>
          <span style={{ fontSize: 'var(--fs-11)', fontWeight: 600, color: AMENDMENT_STATUS[a.status].tone }}>{AMENDMENT_STATUS[a.status].label}</span>
          <span style={soft}>{a.requested_by_name ?? '—'} · {fmtDateOrDash(a.requested_at)}</span>
          <span style={{ ...soft, ...mono, flexBasis: '100%' }}>{amendLinesText(a.old_lines)} → {amendLinesText(a.new_lines)}</span>
          {a.reason && <span style={{ flexBasis: '100%' }}>{a.reason}</span>}
          {a.decision_note && <span style={{ ...soft, flexBasis: '100%' }}>{a.decided_by ?? 'The Purchaser'}: {a.decision_note}</span>}
          {a.po_amendment_no && <span style={soft}>PO amendment {a.po_amendment_no}</span>}
          <span style={{ flex: 1 }} />
          {a.status === 'REQUESTED' && approver && (
            <Button variant="primary" size="sm" onClick={() => void onApprove(a)} disabled={decide.isPending}>Approve</Button>
          )}
          {a.status === 'REQUESTED' && approver && (
            <Button variant="ghost" size="sm" onClick={() => void onReject(a)} disabled={decide.isPending}>Reject…</Button>
          )}
          {a.status === 'REQUESTED' && (approver || Number(a.requested_by) === me) && (
            <Button variant="ghost" size="sm" onClick={() => void onWithdraw(a)} disabled={decide.isPending}>Withdraw</Button>
          )}
        </div>
      ))}
    </div>
  );
}

function LinesTable({ request, onBuild }: { request: ProductRequest; onBuild: ((line: ProductRequestLine, existing: boolean) => void) | null }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={lineTable} aria-label={`Lines of ${request.request_no}`}>
        <thead>
          <tr>
            <th style={th}>#</th>
            <th style={th}>Model / SKU</th>
            <th style={th}>Category</th>
            <th style={th}>Spec</th>
            <th style={{ ...th, textAlign: 'right' }}>Qty</th>
            <th style={th}>Remarks</th>
            {onBuild && <th style={th} />}
          </tr>
        </thead>
        <tbody>
          {request.lines.map((l) => (
            <tr key={l.id}>
              <td style={{ ...td, ...soft }}>{l.line_no}</td>
              <td style={{ ...td, ...mono }}>
                {/* Once the line is built, its SKU code links through to the new
                    catalogue Model (owner 2026-10-16: link 去新建好的 code). The
                    product page is a desktop-only route; the route guard handles a
                    viewer who may not open it, as the PC Order cross-link does. */}
                {l.model?.id
                  ? <Link to={`/scm/product-models/${l.model.id}`} style={{ color: 'var(--c-orange)' }}>{lineProductText(l)}</Link>
                  : lineProductText(l)}
                {l.model ? <span style={soft}> · Model {l.model.modelCode}</span> : null}
              </td>
              <td style={td}>{mfgCategoryLabel(l.category)}</td>
              <td style={td}>{specText(l)}</td>
              <td style={{ ...td, textAlign: 'right' }}>{l.qty}</td>
              <td style={td}>{l.remarks ?? '—'}</td>
              {onBuild && (
                <td style={{ ...td, whiteSpace: 'nowrap' }}>
                  {!l.item_code && (
                    <span style={{ display: 'inline-flex', gap: 6 }}>
                      <Button variant="primary" size="sm" onClick={() => onBuild(l, false)}>Create Model + SKU</Button>
                      <Button variant="secondary" size="sm" onClick={() => onBuild(l, true)}>Existing SKU</Button>
                    </span>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td style={{ ...td, borderBottom: 'none' }} colSpan={4}><span style={soft}>{request.lines.length} line{request.lines.length === 1 ? '' : 's'}</span></td>
            <td style={{ ...td, borderBottom: 'none', textAlign: 'right', fontWeight: 600 }}>{totalQty(request)}</td>
            <td style={{ ...td, borderBottom: 'none' }} colSpan={1 + (onBuild ? 1 : 0)} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function BuildModelForm({ request, line, onDone, onCancel }: { request: ProductRequest; line: ProductRequestLine; onDone: () => void; onCancel: () => void }) {
  const build = useCreateModelFromRequest();
  const notify = useNotify();
  const [modelCode, setModelCode] = useState('');
  const [skuCode, setSkuCode] = useState('');
  const [name, setName] = useState(line.proposed_model_name ?? '');
  const code = modelCode.trim().toUpperCase().replace(/\s+/g, '-');
  const defaultSku = code;
  const save = async () => {
    if (!code) { void notify({ title: 'Not yet complete', body: 'Give the new Model a code.', tone: 'error' }); return; }
    try {
      const res = await build.mutateAsync({ id: request.id, lineId: line.id, modelCode: code, skuCode: skuCode.trim() || null, name: name.trim() || null });
      const left = linesNeedingModel(res.request).length;
      void notify({ title: `${res.sku.code} created`, body: `Model ${res.model.modelCode} · the SKU is in the catalogue but not on POS until someone turns it on. ${left === 0 ? 'Every line has its SKU — raise the Purchase Consignment Order next.' : `${left} line${left === 1 ? '' : 's'} still need${left === 1 ? 's' : ''} a Model.`}` });
      onDone();
    } catch { }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={soft}>Line {line.line_no}: {line.proposed_model_name} · {mfgCategoryLabel(line.category)} · ×{line.qty}</div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Model code *</span>
        <input className={styles.fieldInput} value={modelCode} onChange={(e) => setModelCode(e.target.value)} aria-label="Model code" placeholder="e.g. 5530" style={mono} />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Model name</span>
        <input className={styles.fieldInput} value={name} onChange={(e) => setName(e.target.value)} aria-label="Model name" />
      </label>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>SKU code</span>
        <input className={styles.fieldInput} value={skuCode} onChange={(e) => setSkuCode(e.target.value)} aria-label="SKU code" placeholder={defaultSku || 'defaults to the model code'} style={mono} />
      </label>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={build.isPending}>{build.isPending ? 'Creating…' : 'Create Model + SKU'}</Button>
      </div>
    </div>
  );
}

function LinkSkuForm({ request, line, onDone, onCancel }: { request: ProductRequest; line: ProductRequestLine; onDone: () => void; onCancel: () => void }) {
  const link = useLinkSkuToRequestLine();
  const notify = useNotify();
  const skus = useMfgProducts();
  const skuList = useMemo(() => sortByText(skus.data ?? []), [skus.data]);
  const named = useMemo(() => {
    const want = (line.proposed_model_name ?? '').trim().toUpperCase();
    const hits = want ? skuList.filter((p) => p.name.trim().toUpperCase() === want || p.code.toUpperCase() === want) : [];
    return hits.length === 1 ? hits[0]!.code : '';
  }, [skuList, line.proposed_model_name]);
  const [typed, setTyped] = useState<string | null>(null);
  const code = (typed ?? named).trim();
  const picked = skuList.find((p) => p.code === code);
  const save = async () => {
    if (!picked) { void notify({ title: 'Not yet complete', body: 'Pick a SKU from the list.', tone: 'error' }); return; }
    try {
      const res = await link.mutateAsync({ id: request.id, lineId: line.id, itemCode: picked.code });
      const left = linesNeedingModel(res.request).length;
      void notify({ title: `Line ${line.line_no} is ${res.sku.code}`, body: left === 0 ? 'Every line has its SKU — raise the order next.' : `${left} line${left === 1 ? '' : 's'} still need${left === 1 ? 's' : ''} a SKU.` });
      onDone();
    } catch { }
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      <div style={soft}>Line {line.line_no}: {line.proposed_model_name} · {mfgCategoryLabel(line.category)} · ×{line.qty}</div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>SKU *</span>
        <input className={styles.fieldInput} list="pr-link-skus" value={typed ?? named} onChange={(e) => setTyped(e.target.value)} aria-label="SKU code" placeholder="Type or pick a SKU code…" style={mono} />
        <datalist id="pr-link-skus">{skuList.map((p) => <option key={p.id} value={p.code}>{p.name}</option>)}</datalist>
      </label>
      <div style={soft}>{picked ? `${picked.name} · ${mfgCategoryLabel(picked.category)}` : code ? `${code} is not in the catalogue.` : 'No second SKU is made — the line uses this one.'}</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={link.isPending || !picked}>{link.isPending ? 'Saving…' : 'Use this SKU'}</Button>
      </div>
    </div>
  );
}

type DraftLine = ProductRequestLineInput & { rid: string; newModel: boolean };
const draftLine = (from: ProductRequestLineInput | null): DraftLine => ({
  rid: `l${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  newModel: !!from && !from.itemCode,
  ...(from ?? emptyRequestLine()),
});

export function RequestForm({ initial, onDone, onCancel }: { initial: ProductRequest | null; onDone: (id: string) => void; onCancel: () => void }) {
  const categoryOptions = useProductCategories().active;
  const notify = useNotify();
  const create = useCreateProductRequest();
  const update = useUpdateProductRequest();
  const upload = useUploadProductRequestFile();
  const [pending, setPending] = useState<File[]>([]);
  const pickRef = useRef<HTMLInputElement>(null);
  const [v, setV] = useState<Omit<ProductRequestInput, 'lines'>>(() => ({
    requestType: initial?.request_type ?? 'NEW_PRODUCT',
    application: initial?.application ?? 'CUSTOMER_ORDER',
    specialRemarks: initial?.special_remarks ?? null,
    deliveryLocationId: initial?.delivery_location_id ?? null,
    expectedDeliveryDate: initial?.expected_delivery_date ?? null,
    supplierId: initial?.supplier_id ?? null,
  }));
  const [lines, setLines] = useState<DraftLine[]>(() => (initial && initial.lines.length > 0 ? initial.lines.map((l) => draftLine(lineToInput(l))) : [draftLine(null)]));
  const set = (patch: Partial<Omit<ProductRequestInput, 'lines'>>) => setV((prev) => ({ ...prev, ...patch }));
  const setLine = (rid: string, patch: Partial<DraftLine>) => setLines((prev) => prev.map((l) => (l.rid === rid ? { ...l, ...patch } : l)));
  const isRepack = v.requestType === 'REPACK';

  const skus = useMfgProducts();
  const supplierOptions = useProductRequestSupplierOptions().data?.suppliers ?? [];
  const maint = useMaintenanceConfig('master').data?.data ?? null;
  const fabrics = useFabricTrackings().data ?? [];
  const warehouses = useWarehouses().data ?? [];
  const skuList = useMemo(() => sortByText(skus.data ?? []), [skus.data]);
  const seatSizes = sortByNumeric(maintPickerValues(maint?.sofaSizes ?? [], ''));
  const sofaLegs = sortByNumeric(activeOptions(maint?.sofaLegHeights ?? [], '')).map((o) => o.value);
  const otherLegs = sortByNumeric(activeOptions(maint?.legHeights ?? [], '')).map((o) => o.value);
  const pickableFabrics = useMemo(() => sortByText(fabrics.filter((f) => f.is_active !== false).map((f) => ({ ...f, name: fabricOptionLabel(f) }))), [fabrics]);

  const onItemCode = (rid: string, code: string) => {
    const sku = (skus.data ?? []).find((p) => p.code === code);
    setLine(rid, { itemCode: code || null, proposedModelName: null, ...(sku ? { category: String(sku.category).toUpperCase() } : {}) });
  };
  const lineBody = (l: DraftLine): ProductRequestLineInput => {
    const existing = isRepack || !l.newModel;
    return {
      itemCode: existing ? (l.itemCode ?? '').trim() || null : null,
      proposedModelName: existing ? null : (l.proposedModelName ?? '').trim() || null,
      category: l.category, compartment: l.compartment, fabricCode: l.fabricCode, seatSize: l.seatSize, legSize: l.legSize,
      qty: l.qty, unitPriceSen: l.unitPriceSen, remarks: l.remarks?.trim() || null,
    };
  };
  const missing = lines.flatMap((l, i) => {
    const b = lineBody(l);
    const n = i + 1;
    return [
      !b.itemCode && !b.proposedModelName ? `line ${n}: ${isRepack ? 'the SKU being re-packed' : l.newModel ? "the new Model's name" : 'the SKU'}` : null,
      b.qty > 0 ? null : `line ${n}: the quantity`,
    ].filter(Boolean) as string[];
  });
  const saving = create.isPending || update.isPending;

  const save = async () => {
    if (lines.length === 0) { void notify({ title: 'Not yet complete', body: 'Add at least one product line.', tone: 'error' }); return; }
    if (missing.length > 0) { void notify({ title: 'Not yet complete', body: `Still needed: ${missing.join(', ')}.`, tone: 'error' }); return; }
    const body: ProductRequestInput = { ...v, specialRemarks: v.specialRemarks?.trim() || null, lines: lines.map(lineBody) };
    try {
      const res = initial ? await update.mutateAsync({ id: initial.id, ...body }) : await create.mutateAsync(body);
      for (const f of pending) {
        try {
          const file: PvFilePayload = { name: f.name, mime: docFileMime(f), dataBase64: await fileToBase64(f) };
          await upload.mutateAsync({ id: res.request.id, file });
        } catch { }
      }
      onDone(res.request.id);
    } catch { }
  };

  const grid = (min: number): React.CSSProperties => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 'var(--space-3)' });
  const cell: React.CSSProperties = { fontSize: 'var(--fs-12)', padding: '4px 6px', border: '1px solid var(--hz-c-border)', borderRadius: 6, background: 'var(--hz-c-surface)', width: '100%', minWidth: 0 };

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {initial?.status === 'REJECTED' && initial.decision_note && (
        <div style={{ color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))', fontSize: 'var(--fs-13)' }}>The Purchaser rejected it: {initial.decision_note}</div>
      )}

      <FormSection n={1} title="What kind of request" first>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 'var(--fs-13)' }}>
          {(['NEW_PRODUCT', 'REPACK'] as ProductRequestType[]).map((t) => (
            <label key={t} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input type="radio" name="pr-type" checked={v.requestType === t} onChange={() => { set({ requestType: t }); if (t === 'REPACK') setLines((prev) => prev.map((l) => ({ ...l, newModel: false }))); }} aria-label={REQUEST_TYPE_LABEL[t]} />
              {REQUEST_TYPE_LABEL[t]}{t === 'REPACK' ? <span style={soft}> — re-pack existing SKUs (service)</span> : null}
            </label>
          ))}
        </div>
        <label className={styles.field} style={{ maxWidth: 320 }}>
          <span className={styles.fieldLabel}>Application *</span>
          <select className={styles.fieldInput} value={v.application} onChange={(e) => set({ application: e.target.value as ProductRequestApplication })} aria-label="Application">
            {(Object.keys(APPLICATION_LABEL) as ProductRequestApplication[]).map((a) => <option key={a} value={a}>{APPLICATION_LABEL[a]}</option>)}
          </select>
        </label>
      </FormSection>

      <FormSection n={2} title="Products" required>
        <div style={soft}>One line per product. {isRepack ? 'A repack names the SKU being re-packed.' : 'Pick an existing SKU, or name a Model the catalogue does not have yet.'}</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={lineTable} aria-label="Product lines">
            <thead>
              <tr>
                <th style={th}>#</th>
                <th style={{ ...th, minWidth: 260 }}>Model / SKU</th>
                <th style={{ ...th, minWidth: 110 }}>Category</th>
                <th style={{ ...th, minWidth: 130 }}>Fabric</th>
                <th style={{ ...th, minWidth: 70 }}>Size</th>
                <th style={{ ...th, minWidth: 70 }}>Leg</th>
                <th style={{ ...th, minWidth: 64 }}>Qty</th>
                <th style={{ ...th, minWidth: 140 }}>Remarks</th>
                <th style={th} />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const n = i + 1;
                const existing = isRepack || !l.newModel;
                const isSofa = l.category === 'SOFA';
                return (
                  <tr key={l.rid}>
                    <td style={{ ...td, ...soft }}>{n}</td>
                    <td style={td}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {!isRepack && (
                          <select style={{ ...cell, fontSize: 'var(--fs-11)' }} value={l.newModel ? 'new' : 'existing'} aria-label={`Product kind line ${n}`}
                            onChange={(e) => { const nm = e.target.value === 'new'; setLine(l.rid, { newModel: nm, ...(nm ? { itemCode: null } : { proposedModelName: null }) }); }}>
                            <option value="existing">Existing SKU</option>
                            <option value="new">New Model — not in the catalogue yet</option>
                          </select>
                        )}
                        {existing ? (
                          <input style={{ ...cell, ...mono }} list="pr-skus" value={l.itemCode ?? ''} onChange={(e) => onItemCode(l.rid, e.target.value)} aria-label={`SKU line ${n}`} placeholder="Type or pick a SKU code…" />
                        ) : (
                          <input style={cell} value={l.proposedModelName ?? ''} onChange={(e) => setLine(l.rid, { proposedModelName: e.target.value || null })} aria-label={`New Model name line ${n}`} placeholder="e.g. Aurora 2-seater" />
                        )}
                      </div>
                    </td>
                    <td style={td}>
                      <select style={cell} value={l.category} onChange={(e) => setLine(l.rid, { category: e.target.value })} aria-label={`Category line ${n}`} disabled={existing && !!l.itemCode}>
                        {categoryOptions.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                      </select>
                    </td>
                    <td style={td}>
                      <input style={{ ...cell, ...mono }} list="pr-fabrics" value={l.fabricCode ?? ''} onChange={(e) => setLine(l.rid, { fabricCode: e.target.value || null })} aria-label={`Fabric line ${n}`} placeholder="Fabric code…" />
                    </td>
                    <td style={td}>
                      <input style={cell} list={isSofa ? 'pr-seat-sizes' : undefined} value={l.seatSize ?? ''} onChange={(e) => setLine(l.rid, { seatSize: e.target.value || null })} aria-label={`${isSofa ? 'Sofa size' : 'Size'} line ${n}`} placeholder={isSofa ? '22' : 'Queen'} />
                    </td>
                    <td style={td}>
                      <input style={cell} list={isSofa ? 'pr-leg-sofa' : 'pr-leg-other'} value={l.legSize ?? ''} onChange={(e) => setLine(l.rid, { legSize: e.target.value || null })} aria-label={`Leg size line ${n}`} placeholder="4" />
                    </td>
                    <td style={td}>
                      <NumberInput value={l.qty} sign="unsigned" decimal={false} onValueChange={(q) => setLine(l.rid, { qty: q ?? 0 })} aria-label={`Qty line ${n}`} style={{ ...cell, textAlign: 'right' }} />
                    </td>
                    <td style={td}>
                      <input style={cell} value={l.remarks ?? ''} onChange={(e) => setLine(l.rid, { remarks: e.target.value || null })} aria-label={`Remarks line ${n}`} maxLength={500} placeholder="deeper seat, no piping…" />
                    </td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}>
                      <button type="button" onClick={() => setLines((prev) => prev.filter((x) => x.rid !== l.rid))} aria-label={`Remove line ${n}`} title="Remove line"
                        style={{ ...linkBtn, color: 'var(--fg-muted)', textDecoration: 'none', display: 'inline-flex' }} disabled={lines.length === 1}>
                        <Trash2 size={14} strokeWidth={1.75} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <datalist id="pr-skus">{skuList.map((p) => <option key={p.id} value={p.code}>{p.name} · {mfgCategoryLabel(p.category)}</option>)}</datalist>
        <datalist id="pr-fabrics">{pickableFabrics.map((f) => <option key={f.id} value={f.fabric_code}>{f.name}</option>)}</datalist>
        <datalist id="pr-seat-sizes">{seatSizes.map((o) => <option key={o} value={o} />)}</datalist>
        <datalist id="pr-leg-sofa">{sofaLegs.map((o) => <option key={o} value={o} />)}</datalist>
        <datalist id="pr-leg-other">{otherLegs.map((o) => <option key={o} value={o} />)}</datalist>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Button variant="secondary" size="sm" onClick={() => setLines((prev) => [...prev, draftLine(null)])}>
            <Plus size={14} strokeWidth={1.75} /> Add line
          </Button>
          <span style={soft}>{lines.length} line{lines.length === 1 ? '' : 's'} · {lines.reduce((s, l) => s + (l.qty || 0), 0)} pcs</span>
        </div>
      </FormSection>

      <FormSection n={3} title="Delivery">
        <div style={grid(200)}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Delivery location</span>
            <select className={styles.fieldInput} value={v.deliveryLocationId ?? ''} onChange={(e) => set({ deliveryLocationId: e.target.value || null })} aria-label="Delivery location">
              <option value="">— pick a warehouse / showroom —</option>
              {sortByText(warehouses).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
            </select>
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Expected delivery date</span>
            <DateField fullWidth value={v.expectedDeliveryDate ?? ''} onChange={(iso) => set({ expectedDeliveryDate: iso || null })} className={styles.fieldInput} aria-label="Expected delivery date"
              style={{ background: 'var(--hz-c-surface)', border: '1px solid var(--hz-c-border)', borderRadius: 8 }} />
          </label>
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Special remarks</span>
          <textarea className={styles.fieldInput} rows={2} value={v.specialRemarks ?? ''} onChange={(e) => set({ specialRemarks: e.target.value || null })} aria-label="Special remarks" maxLength={2000} placeholder="Anything the Purchaser should know about the whole request" />
        </label>
      </FormSection>

      {!initial && (
        <FormSection n={4} title="Files">
          <div style={soft}>The supplier's quotation, photos or a drawing — image or PDF, 20 MB each. They attach once the request is sent; an existing request attaches on its own card.</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {pending.map((f, i) => (
              <div key={`${f.name}-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--fs-13)' }}>
                <Paperclip size={14} strokeWidth={1.75} />
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setPending((prev) => prev.filter((_, j) => j !== i))}
                  style={{ ...linkBtn, color: 'var(--fg-muted)', textDecoration: 'none', display: 'inline-flex' }}>
                  <Trash2 size={14} strokeWidth={1.75} />
                </button>
              </div>
            ))}
            {/* A real button, not a link-styled label: the owner missed the link (2026-10-15: 没有反应). */}
            <div>
              <input ref={pickRef} type="file" multiple accept={PV_FILE_ACCEPT} aria-label="Pick files to attach" style={{ display: 'none' }}
                onChange={(e) => { const picked = takePickedFiles(e.target); setPending((prev) => [...prev, ...picked]); }} />
              <Button variant="secondary" size="sm" onClick={() => pickRef.current?.click()}>
                <Paperclip size={14} strokeWidth={1.75} /> Attach file…
              </Button>
            </div>
          </div>
        </FormSection>
      )}

      {/* 方案 C (owner 2026-10-08): the requester names the supplier and the agreed
          prices; the Purchaser records them and the PC Order is seeded from them. */}
      <FormSection n={initial ? 4 : 5} title="Supplier (if agreed)">
        <div style={grid(200)}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Supplier</span>
            <select className={styles.fieldInput} value={v.supplierId ?? ''} onChange={(e) => set({ supplierId: e.target.value || null })} aria-label="Supplier">
              <option value="">— not agreed yet —</option>
              {supplierOptions.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
            </select>
          </label>
        </div>
      </FormSection>

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', paddingTop: 'var(--space-3)' }}>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" size="sm" onClick={() => void save()} disabled={saving}>
          {saving ? 'Sending…' : initial ? (initial.status === 'REJECTED' ? 'Send again' : 'Save') : 'Send to the Purchaser'}
        </Button>
      </div>
    </div>
  );
}

function FormSection({ n, title, required = false, first = false, children }: { n: number; title: string; required?: boolean; first?: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={title} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', padding: 'var(--space-4, 16px) 0', borderTop: first ? 'none' : '1px solid var(--line, #ece9e2)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 'var(--fs-14, 14px)' }}>
        <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: '50%', background: 'var(--c-secondary-a, var(--hz-dk-secondary-a, #2F5D4F))', color: '#fff', fontSize: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{n}</span>
        <span>{title}{required && <span style={{ color: 'var(--c-festive-b, var(--hz-dk-festive-b, #B8331F))' }}> *</span>}</span>
      </div>
      {children}
    </section>
  );
}

export default ProductRequests;
