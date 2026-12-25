import type { ReactNode } from 'react';
import { Edit3, Printer } from 'lucide-react';
import { buildVariantSummary, fmtDate, fmtSen, orderLineIdentity } from '@2990s/shared';
import { formatPhone } from '@2990s/shared/phone';
import { soStreetTail } from '../../../../shared/src/vendor/scm/lib/order-address';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { coverageStateOf } from '../../components/coverage-state';
import { usePrintDocument } from '../../components/scm-v2/PrintChainProvider';
import { SoStockPill, type SoLineSourceFields } from '../../components/SoSourceChips';
import { useStaffLookup } from '../../hooks/useStaffLookup';
import { useOpenDocInTab } from '../../lib/openDocInTab';
import { salesOrderPrintChain } from '../../lib/printChain';
import { useMfgSalesOrderDetail, useMfgSalesOrdersPaged, useSoLineCoverage } from '../../vendor/scm/lib/sales-order-queries';
import { splitDeliveryDates } from '../../vendor/scm/lib/shown-delivery-date';
import { overlaySoLineCoverage } from '../../vendor/scm/lib/so-coverage-overlay';
import { soListPaidSen } from '../../vendor/scm/lib/so-list-balance';
import {
  QuickViewShell, DrawerMetaGrid, DrawerMeta, DrawerSection, DrawerKV, DrawerPartyCard,
  DrawerTotals, DrawerTotal, DrawerLines, DrawerLineRow, DrawerLineItem, drawerErrorText,
} from './QuickViewDrawerParts';
import { statusFor } from './so-list-status';
import { LocationText, brandOf, brandTone, refOf } from './so-row-facts';

/** What the quick view reads of an order's row in the Sales Orders list. */
export type SoQuickViewRow = {
  doc_no: string; so_date: string; status: string;
  debtor_name: string; debtor_code: string | null; agent: string | null; salesperson_id: string | null;
  ref: string | null; customer_so_no: string | null;
  branding: string | null; first_item_branding: string | null; first_item_category: string | null;
  warehouse_name: string | null; sales_location: string | null;
  processing_date: string | null; customer_delivery_date: string | null; amended_delivery_date?: string | null;
  payment_method: string | null; payment_methods_summary?: string;
  phone: string | null; email: string | null;
  address1: string | null; address2: string | null; address3?: string | null; address4?: string | null;
  city: string | null; postcode: string | null; customer_state: string | null;
  local_total_sen: number; paid_total_sen?: number | null;
};

type QuickViewLine = SoLineSourceFields & {
  id?: string; item_code?: string | null; description?: string | null; description2?: string | null;
  variants?: Record<string, unknown> | null; qty?: number | null; unit_price_sen?: number | null; total_sen?: number | null;
  remark?: string | null;
};

const LINE_COLS = 'grid-cols-[minmax(0,1fr)_30px_92px_76px]';
const amountOf = (l: QuickViewLine): number => l.total_sen ?? (l.qty ?? 0) * (l.unit_price_sen ?? 0);

function SalespersonName({ row }: { row: SoQuickViewRow }) {
  const { nameOf } = useStaffLookup();
  return <>{nameOf(row.agent, row.salesperson_id)}</>;
}

/** One order beside the page it was clicked on, the same on the Sales Orders list and on Finance's Order costs.
 *  `row` is null while it is read and `problem` says why it could not be; `actions` is what the page may do to the
 *  order, at the right of the foot. */
export function SalesOrderQuickView({ docNo, row, problem, onClose, onOpenFull, onEdit, onPrint, actions }: {
  docNo: string | null;
  row: SoQuickViewRow | null;
  problem: string | null;
  onClose: () => void;
  onOpenFull: () => void;
  onEdit: () => void;
  onPrint: () => void;
  actions: ReactNode;
}) {
  const detailQ = useMfgSalesOrderDetail(docNo);
  /* Owner 2026-09-20: each line shows its stock, healed by the same coverage read as the list's drill-down, so the two
     cannot disagree. */
  const coverageQ = useSoLineCoverage(docNo);
  const lines = overlaySoLineCoverage((detailQ.data?.items ?? []) as QuickViewLine[], coverageQ.data?.coverage);
  const status = row ? statusFor(row.status) : null;
  const dates = row ? splitDeliveryDates(row) : { customer: null, scheduled: null };
  const totalSen = lines.length > 0 ? lines.reduce((sum, l) => sum + amountOf(l), 0) : row?.local_total_sen ?? 0;
  const paidSen = soListPaidSen(row);
  const owedSen = totalSen - paidSen;

  return (
    <QuickViewShell
      open={docNo !== null}
      onClose={onClose}
      ariaLabel={docNo ? `Sales order ${docNo}` : 'Sales order details'}
      docNo={docNo ?? ''}
      docLabel="Sales Order"
      statusLabel={status?.label ?? null}
      statusTone={status?.tone ?? 'neutral'}
      onOpenFull={onOpenFull}
      footer={(
        <>
          <Button variant="ghost" icon={<Edit3 size={14} />} onClick={onEdit}>Edit</Button>
          <Button variant="ghost" icon={<Printer size={14} />} onClick={onPrint}>Print</Button>
          <div className="flex-1" />
          {actions}
        </>
      )}
    >
      {problem !== null && (
        <div role="alert" className="rounded-lg border border-err/40 bg-err/10 px-4 py-3 text-[12.5px] text-err">
          <strong className="font-semibold">Could not load this order.</strong> {problem}
        </div>
      )}
      {row === null && problem === null && <div className="py-10 text-center text-[12px] text-ink-muted">Loading order…</div>}
      {row && (
        <>
          <div className="text-[19px] font-bold text-ink">{row.debtor_name || '—'}</div>
          <div className="mt-1.5 flex items-center gap-2.5">
            <Badge tone={brandTone(row)} variant="soft" size="xs">{brandOf(row)}</Badge>
            <span className="text-[12.5px] text-ink-muted">Ordered {fmtDate(row.so_date)}</span>
          </div>

          {/* Owner 2026-07-24: Processing and Delivery at a glance, not the order date alone. */}
          <DrawerMetaGrid>
            <DrawerMeta k="Salesperson" v={<SalespersonName row={row} />} />
            <DrawerMeta k="Location" v={<LocationText row={row} />} />
            <DrawerMeta k="Ref No." v={refOf(row)} mono />
            <DrawerMeta k="Branding" v={brandOf(row)} />
            <DrawerMeta k="Order date" v={fmtDate(row.so_date)} />
            <DrawerMeta k="Processing" v={fmtDate(row.processing_date)} />
            <DrawerMeta k="Customer date" v={fmtDate(dates.customer)} />
            <DrawerMeta k="Scheduled" v={fmtDate(dates.scheduled)} />
            <DrawerMeta k="Payment" v={row.payment_methods_summary || row.payment_method || '—'} />
          </DrawerMetaGrid>

          <DrawerSection>Customer &amp; delivery</DrawerSection>
          <DrawerPartyCard name={row.debtor_name} code={row.debtor_code}>
            <DrawerKV k="Phone" v={formatPhone(row.phone) || '—'} />
            <DrawerKV k="Email" v={row.email || '—'} />
            <DrawerKV
              k="Address"
              v={[row.address1, row.address2, ...soStreetTail(row), row.city, row.postcode, row.customer_state].filter(Boolean).join(', ') || '—'}
            />
          </DrawerPartyCard>

          <DrawerSection>Order lines</DrawerSection>
          <DrawerLines
            cols={LINE_COLS}
            headings={[{ label: 'Item' }, { label: 'Qty', right: true }, { label: 'Amount', right: true }, { label: 'Stock' }]}
            loading={detailQ.isLoading}
            error={drawerErrorText(detailQ)}
            empty={lines.length === 0}
          >
            {lines.map((l, i) => {
              /* Owner 2026-07-15 / 2026-07-24: the item CODE, then its colour, size and options as they stand now; the
                 stored description2 can be stale. */
              const { primary, secondary } = orderLineIdentity({
                code: l.item_code,
                description: l.description,
                variant: buildVariantSummary(l.item_group ?? '', l.variants ?? null) || (l.description2 ?? ''),
              });
              return (
                <DrawerLineRow key={l.id ?? i} cols={LINE_COLS}>
                  <DrawerLineItem primary={primary} secondary={secondary} remark={l.remark} />
                  <span className="text-right font-money text-[12.5px] text-ink-secondary">{l.qty ?? 0}</span>
                  <span className="text-right font-money text-[12.5px] font-semibold text-ink">{fmtSen(amountOf(l))}</span>
                  <span className="min-w-0"><SoStockPill line={l} /></span>
                </DrawerLineRow>
              );
            })}
          </DrawerLines>
          {coverageStateOf(coverageQ) === 'unavailable' && (
            <div className="mt-1.5 text-[11.5px] text-ink-muted">Stock is as last saved: the live check did not load.</div>
          )}

          <DrawerTotals>
            <DrawerTotal k="Subtotal" v={fmtSen(totalSen)} />
            <DrawerTotal k="Total" v={fmtSen(totalSen)} strong />
            {paidSen > 0 && <DrawerTotal k="Paid" v={fmtSen(paidSen)} tone="success" />}
            {owedSen !== 0 && <DrawerTotal k={owedSen < 0 ? 'Over-collected' : 'Outstanding'} v={fmtSen(owedSen)} tone="error" />}
          </DrawerTotals>
        </>
      )}
    </QuickViewShell>
  );
}

/** The same quick view for a page that knows only the order's number: it reads the order's own row of the Sales Orders
 *  list, so both places show the same figures. */
export function SalesOrderQuickViewByNumber({ docNo, onClose }: { docNo: string | null; onClose: () => void }) {
  const openInTab = useOpenDocInTab();
  const printDocument = usePrintDocument();
  const q = useMfgSalesOrdersPaged({ page: 0, pageSize: 1, cols: docNo === null ? {} : { erp_doc_no: [docNo] }, enabled: docNo !== null });
  const row = ((q.data?.salesOrders ?? []) as SoQuickViewRow[]).find((r) => r.doc_no === docNo) ?? null;
  const notFound = q.isSuccess && !q.isPlaceholderData && row === null ? 'It is not on the Sales Orders list.' : null;
  const page = `/scm/sales-orders/${encodeURIComponent(docNo ?? '')}`;
  return (
    <SalesOrderQuickView
      docNo={docNo}
      row={row}
      problem={q.isError ? q.error.message : notFound}
      onClose={onClose}
      onOpenFull={() => openInTab(page)}
      onEdit={() => openInTab(`${page}?edit=1`)}
      onPrint={() => { if (docNo !== null) printDocument(salesOrderPrintChain({ doc_no: docNo }).own); }}
      actions={null}
    />
  );
}
