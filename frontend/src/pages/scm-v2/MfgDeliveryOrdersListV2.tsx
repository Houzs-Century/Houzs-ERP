
import { chainText, displayChains, type SourceChain } from "../../lib/sourceChain";
import { DoHeaderNote, DoLineRemarks } from "../../components/DoRemarks";
import type { DoLineFacts } from "../../../../shared/src/lib/do-line-facts";
import { SourceChainChips } from "../../components/SourceChainChips";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { serverConditionCols } from "../../components/dataTableConditionFilters";
import { funnelTicked } from "../../hooks/useServerColumnFunnels";
import { statusFor, doCancellableStatus, doRevenueSen, type StatusTab } from "./do-list-status";
import { deliveryOrderRowMenu } from "./row-menus";
import { doCountsAsInvoiceable, doCountsAsDelivered } from "../../vendor/shared/do-shipped-states";
import { useDoCancelAction } from "./use-do-cancel-action";
import { brandingToneForLabel } from "../../lib/brandingTone";
import { canViewScmCosting, canOperateDeliveryOrders } from "../../auth/salesAccess";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Plus,
  ChevronDown,
  Truck,
  Wrench,
  PackageCheck,
  LayoutGrid,
  Table as TableIcon,
  X as XIcon,
  ExternalLink,
  Edit3,
  Printer,
  CheckCircle2,
  Receipt,
  ArrowRightLeft,
} from "lucide-react";
import { PrintPreviewBatchModal, usePrintPreview } from "../../components/scm-v2/PrintPreviewModal";
import { usePrintDocument } from "../../components/scm-v2/PrintChainProvider";
import { deliveryOrderPrintChain } from "../../lib/printChain";
import { fetchPrintBundle } from "../../lib/printDocumentPdf";
import type { PdfAction } from "../../vendor/scm/lib/pdf-common";
import { PageHeader } from "../../components/Layout";
import { MrpAsOf } from "../../components/MrpAsOf";
import { StatCard } from "../../components/StatCard";
import { FilterPills } from "../../components/FilterPills";
import { TabStrip } from "../../components/TabStrip";
import { DoPackingListsView } from "../../vendor/scm/components/DoPackingListsView";
import { DataTable, type Column, type ColumnLayoutPreset } from "../../components/DataTable";
import { DELIVER_BEFORE_LABEL, isAfterDeliverBefore } from "../../vendor/scm/lib/deliver-before";
import { DeliverBeforeText } from "../../vendor/scm/components/DeliverBeforeText";
import { fetchDoExportRows } from "../../vendor/scm/lib/so-list-export";
import { compareDoPrintOrder, type DoPrintHeader } from "../../vendor/scm/lib/delivery-date-group";
import type { DoDateBy } from "../../vendor/scm/lib/delivery-order-queries";
import { DoDateFilter } from "./DoDateFilter";
import { DoRestCell, doChargeColumns, doLineColumnKeys, doLineColumns, doRestAware, financeColumns, moneyColumn } from "./so-do-list-columns";
import { DO_LABELS, doStatusWord, type DoBookHeader, type DoListLine } from "../../vendor/scm/lib/do-line-export-columns";
import {
  DocumentLinesExpansion,
  sourcePoTitle,
  ChipOverflow,
  StockAdjChip,
  type DocumentDrillLine,
} from "../../components/DocumentLinesExpansion";
import { useMfgCustomers } from "../../vendor/scm/lib/sales-order-queries";
import { ListPager } from "../../components/ListPager";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useVisibleRows } from "../../hooks/useVisibleRows";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { NextStepNote } from "../../components/NextStepNote";
import { postageStatusReason } from "../../vendor/shared/do-header-lock";
import {
  doAdvanceBlockReason,
  doAdvanceStep,
  siTransferBlockReason,
} from "../../vendor/scm/lib/do-next-step";
import { PullToRefresh } from "../../components/PullToRefresh";
import { ListErrorPanel, SearchPendingPanel, SearchProgress } from "../../components/SearchProgress";
import { useStaffLookup } from "../../hooks/useStaffLookup";
import { useBranding } from "../../hooks/useBranding";
import { shortCompanyName } from "../../lib/branding";
import { useDebouncedSearchTerm, useSearchResultTransition } from "../../hooks/useServerSearch";
import {
  useMfgDeliveryOrdersPaged,
  useMfgDeliveryOrderDetail,
  useUpdateMfgDeliveryOrderStatus,
} from "../../vendor/scm/lib/delivery-order-queries";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { useNotify } from "../../vendor/scm/components/NotifyDialog";
import { useChoice } from "../../vendor/scm/components/ChoiceDialog";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "../../lib/utils";
import { convertToLink, transferToLabel, transferFromLabel, transferFromColumnLabel } from "../../lib/convertScope";
import { isCancelledDocStatus } from "../../lib/scm";
import { ResizableDetailDrawer } from "../../components/ResizableDetailDrawer";
import { useAuth } from "../../auth/AuthContext";
import { buildVariantSummary, fmtSen, fmtDate, orderLineIdentity } from "@2990s/shared";
import { formatPhone } from "@2990s/shared/phone";
import { useHoldAction } from "./use-hold-action";
import { StatusWithHold, rowIsHeld, type HoldFields } from "../../vendor/scm/components/HoldChip";
import { customerRefOf } from '../../../../shared/src/lib/customer-ref';
import { todayMyt } from "../../vendor/scm/lib/dates";
import { myStateLabel } from "../../vendor/scm/lib/canonical-state";


const REST_COLUMNS: ReadonlySet<string> = new Set(["source_pos", "invoiced_si_nos", ...doLineColumnKeys()]);

type DoRow = HoldFields & {
  id: string;
  do_number: string;
  delivery_type?: string | null;
  so_doc_no: string | null;
  do_date: string;
  expected_delivery_at: string | null;
  customer_delivery_date: string | null;
  customer_deliver_by_date?: string | null;
  so_processing_date?: string | null;
  debtor_name: string;
  debtor_code: string | null;
  salesperson_id: string | null;
  sales_location: string | null;
  customer_so_no: string | null;
  po_doc_no: string | null;
  /** Source PO(s) this DO's shipped goods came from (batch_no = source PO on the
   *  OUT movements ∪ consumed FIFO lots). "—" for un-batched (plain-FIFO /
   *  pre-batch) stock. A DO is a sales-side doc, so it shows Source PO, not an
   *  Assigned SO (owner 2026-07-31). */
  source_pos?: string[] | null;
  source_sos?: string[] | null;
  /** Shipped (at least partly) from a PO-less stock ADJUSTMENT lot — renders a
   *  "STOCK ADJ" chip so the cell is explained, never blank (owner 2026-08-01). */
  source_adj?: boolean;
  source_chains?: SourceChain[];
  ref: string | null;
  signature_data?: string | null; pod_r2_key?: string | null;
  branding: string | null;
  driver_name: string | null;
  vehicle: string | null;
  phone: string | null;
  email: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  postcode: string | null;
  customer_state: string | null;
  status: string;
  currency: string;
  local_total_sen: number;
  line_count?: number;
  lifecycle_state?: "shipped" | "invoiced" | "returned";
  invoiced_si_nos?: string[] | null;
  return_nos?: string[] | null;
  is_dropship?: boolean;
  isDropship?: boolean;
  venue: string | null;
  note: string | null;
  customer_type: string | null;
  building_type: string | null;
  mattress_sofa_sen?: number;
  bedframe_sen?: number;
  accessories_sen?: number;
  others_sen?: number;
  service_sen?: number;
  mattress_sofa_cost_sen?: number;
  bedframe_cost_sen?: number;
  accessories_cost_sen?: number;
  others_cost_sen?: number;
  service_cost_sen?: number;
  total_cost_sen?: number;
  total_margin_sen?: number;
  margin_pct_basis?: number;
  lines?: DoListLine[];
} & Partial<DoBookHeader>;



const fmtRm = (centi: number): string => fmtSen(centi);


const refOf = (r: DoRow): string => customerRefOf(r) || "—";

const soOf = (r: DoRow): string => r.so_doc_no || "—";

const brandOf = (r: DoRow): string => r.branding || "—";
const brandTone = brandingToneForLabel;



function SplitDropdown({
  onFromSo,
  onDuplicate,
}: {
  onFromSo: () => void;
  onDuplicate: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex h-9 items-center rounded-md border border-primary/60 bg-primary/10 px-2.5 text-primary hover:bg-primary/20"
      >
        <ChevronDown size={14} />
      </button>
      {open && (
        <>
          <div
            className="fixed inset-0 z-[80]"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div
            role="menu"
            className="absolute right-0 top-full z-[81] mt-1.5 min-w-[220px] rounded-md border border-border bg-surface py-1 shadow-slab"
          >
            <button
              type="button"
              className="block w-full px-3.5 py-2 text-left text-[12.5px] text-ink hover:bg-primary-soft"
              onClick={() => {
                setOpen(false);
                onFromSo();
              }}
            >
              New from Sales Order
            </button>
            <button
              type="button"
              className="block w-full px-3.5 py-2 text-left text-[12.5px] text-ink hover:bg-primary-soft"
              onClick={() => {
                setOpen(false);
                onDuplicate();
              }}
            >
              Duplicate last DO
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function ViewToggle({
  value,
  onChange,
}: {
  value: "table" | "cards";
  onChange: (v: "table" | "cards") => void;
}) {
  const btn = (which: "table" | "cards", label: string, Icon: typeof TableIcon) => {
    const active = value === which;
    return (
      <button
        type="button"
        onClick={() => onChange(which)}
        aria-pressed={active}
        className={cn(
          "inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider transition-colors",
          active
            ? "bg-primary text-white shadow-sm"
            : "text-ink-secondary hover:bg-primary-soft hover:text-primary"
        )}
      >
        <Icon size={13} />
        {label}
      </button>
    );
  };
  return (
    <div className="inline-flex items-center gap-0.5 rounded-md border border-border bg-surface p-1 shadow-stone">
      {btn("table", "Table", TableIcon)}
      {btn("cards", "Cards", LayoutGrid)}
    </div>
  );
}


function CardsGrid({ rows, onOpen }: { rows: DoRow[]; onOpen: (r: DoRow) => void }) {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-surface px-6 py-16 text-center shadow-stone">
        <div className="text-[13px] font-semibold text-ink">No delivery orders</div>
        <div className="mt-1 text-[12px] text-ink-muted">
          No orders match the current filters. Try Reset layout to clear the search
          and status tabs.
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
      {rows.map((r) => {
        const st = statusFor(r.status);
        const brand = brandOf(r);
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onOpen(r)}
            className="group relative overflow-hidden rounded-lg border border-border bg-surface px-4 py-4 text-left shadow-stone transition-all duration-200 hover:-translate-y-px hover:border-primary/40 hover:shadow-slab focus:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-docno text-[12.5px] font-semibold text-ink">
                {r.do_number}
              </span>
              <StatusWithHold tone={st.tone} label={st.label} row={r} />
            </div>
            <div className="mt-2 truncate text-[15px] font-semibold text-ink">
              {r.debtor_name || "—"}
            </div>
            <div className="mt-1 flex items-center gap-2">
              <Badge tone={brandTone(brand)} variant="soft" size="xs">
                {brand}
              </Badge>
              <span className="text-[11.5px] text-ink-muted">{fmtDate(r.do_date)}</span>
            </div>
            <div className="mt-3.5 flex items-end justify-between border-t border-border-subtle pt-3">
              <div className="min-w-0">
                <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                  {transferFromColumnLabel('so')}
                </div>
                <div className="mt-0.5 truncate font-mono text-[12px] font-semibold text-ink-secondary">
                  {soOf(r)}
                </div>
              </div>
              <span className="font-money text-[15px] font-bold text-ink">
                {fmtRm(r.local_total_sen)}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}


function DetailDrawer({
  row,
  onClose,
  onOpenFull,
  onEdit,
  onPrint,
  onAdvance,
  onConvertToSi,
  salespersonName,
  canWrite,
}: {
  row: DoRow | null;
  onClose: () => void;
  onOpenFull: () => void;
  onEdit: () => void;
  onPrint: () => void;
  onAdvance: () => void;
  onConvertToSi: () => void;
  canWrite: boolean;
  salespersonName: string;
}) {
  const detailQ = useMfgDeliveryOrderDetail(row?.id ?? null);
  const items: Array<{
    item_code?: string;
    product_name?: string;
    description?: string;
    description2?: string;
    item_group?: string;
    variants?: Record<string, unknown> | null;
    qty?: number;
    unit_price_sen?: number;
    amount_sen?: number;
    total_sen?: number;
  } & DoLineFacts> =
    ((detailQ.data as { items?: unknown[] } | undefined)?.items as Array<{
      item_code?: string;
      product_name?: string;
      description?: string;
      description2?: string;
      item_group?: string;
      variants?: Record<string, unknown> | null;
      qty?: number;
      unit_price_sen?: number;
      amount_sen?: number;
      total_sen?: number;
    } & DoLineFacts>) ?? [];
  const detailHeader = (detailQ.data as { deliveryOrder?: { note?: string | null; notes?: string | null } } | undefined)?.deliveryOrder;

  const open = !!row;
  const st = row ? statusFor(row.status) : null;

  const advanceStep = doAdvanceStep(row?.status);
  const byCourier = postageStatusReason(row);
  const advanceReason = byCourier ?? doAdvanceBlockReason(row?.status);
  const siReason = siTransferBlockReason(row?.status);
  const canConvertToSi = siReason === null;

  const totalSen = row?.local_total_sen ?? 0;

  return (
    <ResizableDetailDrawer
      open={open}
      onClose={onClose}
      ariaLabel={row ? `Delivery order ${row.do_number}` : "Delivery order details"}
    >
        {row && st && (
          <>
            <div className="flex h-[60px] shrink-0 items-center gap-3 bg-sidebar px-5 text-sidebar-ink">
              <button
                type="button"
                onClick={onClose}
                className="text-sidebar-ink-muted hover:text-sidebar-ink"
                aria-label="Close details"
              >
                <XIcon size={18} />
              </button>
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[14px] font-bold tracking-wide">
                  {row.do_number}
                </div>
                <div className="mt-0.5 text-[11px] text-sidebar-ink-muted">Delivery Order</div>
              </div>
              <button
                type="button"
                onClick={onOpenFull}
                className="inline-flex items-center gap-1.5 rounded-md border border-accent-bright/40 px-2.5 py-1.5 text-[11.5px] font-semibold text-accent-bright hover:bg-accent-bright/10"
              >
                <span className="max-sm:sr-only">Open full page</span> <ExternalLink size={12} />
              </button>
              <Badge tone={st.tone} variant="solid" size="xs">
                {st.label}
              </Badge>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              <div className="text-[19px] font-bold text-ink">{row.debtor_name || "—"}</div>
              <div className="mt-1.5 flex items-center gap-2.5">
                <Badge tone={brandTone(brandOf(row))} variant="soft" size="xs">
                  {brandOf(row)}
                </Badge>
                <span className="text-[12.5px] text-ink-muted">
                  Issued {fmtDate(row.do_date)}
                </span>
              </div>

              <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-surface-2 px-4 py-4">
                <MetaItem k={transferFromColumnLabel('so')} v={soOf(row)} mono />
                <MetaItem k="Ref No." v={refOf(row)} mono />
                {/* Owner 2026-07-24 — Processing date (linked SO's
                    processing_date) must be visible in every quick view. */}
                <MetaItem k="Processing" v={fmtDate(row.so_processing_date ?? null)} />
                <MetaItem k="Delivery Date" v={fmtDate(row.customer_delivery_date)} />
                <MetaItem k={DELIVER_BEFORE_LABEL} v={<DeliverBeforeText value={row.customer_deliver_by_date} late={isAfterDeliverBefore(row.customer_delivery_date, row.customer_deliver_by_date)} className={null} toneClassName={null} />} />
                <MetaItem k="Expected at" v={fmtDate(row.expected_delivery_at)} />
                <MetaItem k="Driver" v={row.driver_name || "—"} />
                <MetaItem k="Vehicle" v={row.vehicle || "—"} />
                <MetaItem k="Location" v={row.sales_location || "—"} />
                <MetaItem k="Salesperson" v={salespersonName} />
              </dl>
              <DoHeaderNote header={detailHeader} />

              <SectionHeading>Customer &amp; delivery</SectionHeading>
              <div className="overflow-hidden rounded-lg border border-border bg-surface">
                <div className="flex items-center gap-3 border-b border-border-subtle px-4 py-3.5">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[13px] font-bold text-accent-ink">
                    {(row.debtor_name || "C")
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((w) => w[0]?.toUpperCase())
                      .join("") || "C"}
                  </span>
                  <div className="min-w-0">
                    <div className="text-[14px] font-bold text-ink">{row.debtor_name}</div>
                    {row.debtor_code && (
                      <div className="mt-0.5 font-mono text-[11.5px] text-ink-muted">
                        {row.debtor_code}
                      </div>
                    )}
                  </div>
                </div>
                <RowKV k="Phone" v={formatPhone(row.phone) || "—"} />
                <RowKV k="Email" v={row.email || "—"} />
                <RowKV
                  k="Address"
                  v={
                    [row.address1, row.address2, row.city, row.postcode, row.customer_state]
                      .filter(Boolean)
                      .join(", ") || "—"
                  }
                />
              </div>

              <SectionHeading>Line items</SectionHeading>
              <div className="overflow-hidden rounded-lg border border-border">
                <div className="grid grid-cols-[1fr_52px_82px_92px] gap-2 border-b border-border-subtle bg-surface-2 px-4 py-2 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                  <span>Item</span>
                  <span className="text-right">Qty</span>
                  <span className="text-right">Unit</span>
                  <span className="text-right">Amount</span>
                </div>
                {detailQ.isLoading && (
                  <div className="px-4 py-8 text-center text-[12px] text-ink-muted">
                    Loading lines…
                  </div>
                )}
                {!detailQ.isLoading && items.length === 0 && (
                  <div className="px-4 py-8 text-center text-[12px] text-ink-muted">
                    No lines
                  </div>
                )}
                {items.map((l, i) => {
                  const amt =
                    l.amount_sen ??
                    l.total_sen ??
                    (l.qty ?? 0) * (l.unit_price_sen ?? 0);
                  const { primary, secondary } = orderLineIdentity({
                    code: l.item_code || l.item_code,
                    description: l.description || l.product_name,
                    variant:
                      buildVariantSummary(l.item_group ?? "others", l.variants ?? null) ||
                      (l.description2 ?? ""),
                  });
                  return (
                    <div
                      key={i}
                      className="grid grid-cols-[1fr_52px_82px_92px] items-start gap-2 border-b border-border-subtle px-4 py-3 last:border-b-0"
                    >
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium leading-snug text-ink">
                          {primary || "—"}
                        </div>
                        {secondary && (
                          <div className="mt-0.5 text-[11.5px] leading-snug text-ink-secondary">
                            {secondary}
                          </div>
                        )}
                        <DoLineRemarks line={l} />
                      </div>
                      <span className="text-right font-money text-[12.5px] text-ink-secondary">
                        {l.qty ?? 0}
                      </span>
                      <span className="text-right font-money text-[12.5px] text-ink-secondary">
                        {fmtRm(l.unit_price_sen ?? 0)}
                      </span>
                      <span className="text-right font-money text-[12.5px] font-semibold text-ink">
                        {fmtRm(amt)}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="mt-4 rounded-lg border border-border bg-surface px-5 py-4">
                <TotalRow k="DO total" v={fmtRm(totalSen)} strong />
              </div>
            </div>

            <div className="shrink-0 border-t border-border bg-surface px-5 py-3">
            {canWrite && (
              <div className="mb-2 flex flex-col gap-0.5">
                <NextStepNote id="do-drawer-advance-reason" reason={advanceReason} />
                <NextStepNote id="do-drawer-si-reason" reason={siReason} />
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {canWrite && (
                <Button variant="ghost" icon={<Edit3 size={14} />} onClick={onEdit}>
                  Edit
                </Button>
              )}
              <Button variant="ghost" icon={<Printer size={14} />} onClick={onPrint}>
                Print
              </Button>
              <div className="flex-1" />
              {/* TWO FIXED SLOTS, NEVER ONE SLOT WITH THREE VERBS. This footer
                  is the screen the owner was looking at on 2026-08-18: one green
                  button said "Mark signed" on a dispatched row and "Transfer to
                  Sales Invoice" on a signed one — same pixels, different action,
                  status badge the only clue. Advance and transfer now each keep
                  one meaning, disabled with a reason rather than swapped out.
                  The third verb, "Reopen", is gone entirely: the server refuses
                  every transition out of CANCELLED (`do_cancelled_final`), so it
                  could not once have worked. Full account: do-next-step.ts. */}
              {canWrite && advanceStep && (
                <Button
                  variant="secondary"
                  icon={<CheckCircle2 size={14} />}
                  onClick={onAdvance}
                  disabled={byCourier !== null}
                  title={byCourier ?? undefined}
                  aria-describedby={byCourier ? "do-drawer-advance-reason" : undefined}
                >
                  {advanceStep.label}
                </Button>
              )}
              {canWrite && (
                <Button
                  variant="primary"
                  icon={<Receipt size={14} />}
                  onClick={onConvertToSi}
                  disabled={!canConvertToSi}
                  title={siReason ?? undefined}
                  aria-describedby={siReason ? "do-drawer-si-reason" : undefined}
                >
                  {transferToLabel('si')}
                </Button>
              )}
            </div>
            </div>
          </>
        )}
    </ResizableDetailDrawer>
  );
}

function MetaItem({ k, v, mono }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
        {k}
      </dt>
      <dd
        className={cn(
          "mt-0.5 text-[13px] font-semibold text-ink",
          mono && "font-mono"
        )}
      >
        {v}
      </dd>
    </div>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2.5 mt-6 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
      {children}
    </div>
  );
}

function RowKV({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-border-subtle px-4 py-2.5 last:border-b-0">
      <span className="w-20 shrink-0 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
        {k}
      </span>
      <span className="flex-1 text-[13px] font-semibold leading-relaxed text-ink">
        {v}
      </span>
    </div>
  );
}

function TotalRow({
  k,
  v,
  strong,
}: {
  k: string;
  v: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between py-1.5">
      <span
        className={cn(
          "text-[12px] text-ink-muted",
          strong && "text-[13px] font-semibold text-ink"
        )}
      >
        {k}
      </span>
      <span
        className={cn(
          "font-money text-[13px] font-semibold",
          strong && "text-[15px] font-bold text-ink"
        )}
      >
        {v}
      </span>
    </div>
  );
}

const SORT_COL_MAP: Record<string, string> = {
  delivery_date: "customer_delivery_date",
};

/* AutoCount's Delivery Order Detail Listing, layout "LISTING ITEM DETAIL", in
   its order, without its prices (a delivery order file carries none). Offered
   in the Columns panel only: NOT a default — the company default an admin saved
   for this table decides what people see (owner 2026-09-15). Doc No is
   alwaysVisible, so it is implicit here. */
const DO_LAYOUT_PRESETS: ColumnLayoutPreset[] = [
  {
    id: "do-autocount",
    label: "AutoCount: LISTING ITEM DETAIL",
    hint: "One row per line in the Export",
    columns: [
      "do_date", "debtor_code", "debtor_name", "salesperson", "currency", "item_code", "detail_description",
      "detail_description_2", "uom", "line_location", "qty", "po_doc_no", "item_group",
    ],
  },
];


type DoDrillItem = {
  item_code?: string;
  product_name?: string;
  description?: string;
  /* Variant fields — the SAME payload the quick-view drawer above already
     renders; the drill-down previously dropped them and showed the bare
     name + code (owner 2026-07-24, "为什么没有这个 description 的呢？全部文件
     by right 都要一样的啦"). */
  item_group?: string | null;
  variants?: Record<string, unknown> | null;
  description2?: string | null;
  qty?: number;
  unit_price_sen?: number;
  amount_sen?: number;
  total_sen?: number;
  /* Source PO(s) this DO line's shipped goods came from (owner 2026-07-31) — the
     durable batch_no = source-PO hard link resolved by the DO detail endpoint
     from the OUT movements ∪ consumed FIFO lots. A DO is a sales-side doc, so it
     shows Source PO, not an Assigned SO. */
  source_pos?: string[] | null;
  source_sos?: string[] | null;
  /* Shipped (at least partly) from a PO-less stock ADJUSTMENT lot — renders a
     "STOCK ADJ" chip so the cell is explained, never blank (owner 2026-08-01). */
  source_adj?: boolean;
  source_chains?: SourceChain[];
  source_state?: 'locked' | 'worked_out' | null;
};

function DoLinesExpansion({ doId }: { doId: string }) {
  const navigate = useNavigate();
  const detailQ = useMfgDeliveryOrderDetail(doId);
  const items =
    ((detailQ.data as { items?: unknown[] } | undefined)?.items as DoDrillItem[]) ??
    [];
  const lines: DocumentDrillLine[] = items.map((l) => ({
    itemGroup: l.item_group ?? null,
    code: l.item_code || l.item_code || null,
    description: l.description || l.product_name || null,
    description2: l.description2 ?? null,
    variants: l.variants ?? null,
    qty: Number(l.qty ?? 0),
    amountSen: l.amount_sen ?? l.total_sen ?? (l.qty ?? 0) * (l.unit_price_sen ?? 0),
    sourcePos: l.source_pos ?? [],
    sourceAdj: l.source_adj ?? false,
    sourceChains: l.source_chains ?? [],
    sourceState: l.source_state ?? null,
  }));
  return (
    <div className="flex flex-col gap-2">
      <DocumentLinesExpansion
        isLoading={detailQ.isLoading}
        coverage="ready"
        isError={Boolean(detailQ.error)}
        errorMessage={detailQ.error instanceof Error ? detailQ.error.message : null}
        lines={lines}
        emptyLabel="No lines on this delivery order."
        showSourcePo
      />
    </div>
  );
}


export function MfgDeliveryOrdersListV2() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { nameOf: salespersonNameOf } = useStaffLookup();
  const notify = useNotify();
  const holdAction = useHoldAction("do");
  const { cancelDo } = useDoCancelAction();
  const askChoice = useChoice();
  const branding = useBranding();
  const { user, can, pageAccess } = useAuth();
  const canFinance = canViewScmCosting(user);
  const canWriteDo = canOperateDeliveryOrders(user, can, pageAccess);

  /* ?tab=packing — the Packing Lists view (owner 2026-11-27): one sheet per
     lorry for a date. The order list is not fetched while it is open. */
  const pageTab: "orders" | "packing" = params.get("tab") === "packing" ? "packing" : "orders";
  const setPageTab = (t: "orders" | "packing") => {
    const next = new URLSearchParams(params);
    if (t === "packing") next.set("tab", "packing");
    else {
      next.delete("tab"); next.delete("date"); next.delete("unassigned");
      if (next.get("view") === "lorry" || next.get("view") === "region") next.delete("view");
    }
    setParams(next, { replace: true });
  };
  const pageTabs = (
    <TabStrip
      value={pageTab}
      onChange={setPageTab}
      options={[{ value: "orders", label: "Delivery orders" }, { value: "packing", label: "Packing Lists" }]}
    />
  );
  const status = (params.get("status") ?? "all") as StatusTab;
  const view = (params.get("view") ?? "table") as "table" | "cards";
  const search = params.get("q") ?? "";
  const dateFrom = params.get("from") ?? "";
  const dateTo = params.get("to") ?? "";
  const dateBy: DoDateBy = params.get("dateBy") === "do" ? "do" : "delivery";
  const page = Math.max(0, parseInt(params.get("page") ?? "0", 10) || 0);
  const [pageSize, setPageSize] = useLocalStorage<number>("scm:perpage:delivery-orders", 50);

  const [selected, setSelected] = useState<DoRow | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  /* Server-filterable column funnels the grid pushes down (owner 2026-09-16) so
     pagination runs over the filtered set: Customer (debtor) Name + Currency.
     Debtor CODE (grid value prefers ac_debtor_code) and line-level / MRP funnels
     stay client-side on the loaded page. */
  const [serverFunnels, setServerFunnels] = useState<{ debtorNames?: string[]; currencies?: string[]; cols?: Record<string, string[]> }>({});
  const customersQ = useMfgCustomers();
  const customerNames = useMemo(
    () => [...new Set((customersQ.data?.customers ?? []).map((cst) => cst.name).filter((n): n is string => !!n))],
    [customersQ.data],
  );
  const [sort, setSort] = useState<string | undefined>(undefined);
  const [sortReady, setSortReady] = useState(false);
  const listReady = sortReady || view !== "table";
  const [restFiltered, setRestFiltered] = useState(false);
  const { requestTerm: debouncedSearch } = useDebouncedSearchTerm(search);

  const apiStatus = status === "all" ? undefined : status;

  const { data, isLoading, isFetching, isPlaceholderData, error, refetch, mrp: mrpStatus, rest } = useMfgDeliveryOrdersPaged({
    enabled: pageTab === "orders" && listReady,
    page,
    pageSize,
    status: apiStatus,
    q: debouncedSearch,
    sort,
    from: dateFrom || undefined,
    to: dateTo || undefined,
    dateBy,
    ...serverFunnels,
  });
  const searchTransition = useSearchResultTransition({
    inputTerm: search,
    requestTerm: debouncedSearch,
    isFetching,
    isPlaceholderData,
    hasData: data !== undefined,
    hasError: Boolean(error),
  });
  const waitForRest = restFiltered && rest.pending;
  const listLoading = !listReady || isLoading || searchTransition.isSearching || waitForRest;
  const statsFailed = Boolean(error);
  const statsPending =
    isLoading || isPlaceholderData || Boolean(error) || searchTransition.resultsAreStale || waitForRest;
  const updateStatus = useUpdateMfgDeliveryOrderStatus();

  const rows = (data?.deliveryOrders ?? []) as DoRow[];
  const total = data?.total ?? 0;
  const counts: Record<string, number> = data?.statusCounts ?? {};

  /* The rows the TABLE is showing — the server page minus whatever the
     per-column funnels hide (owner 2026-08-13, following the Purchase Orders
     fix). See hooks/useVisibleRows for why summarising the server page put two
     contradictory numbers on one screen. */
  const visible = useVisibleRows(rows);

  const revenueSen = useMemo(() => doRevenueSen(visible.rows, status), [visible.rows, status]);

  const visibleBucketCounts = useMemo(() => {
    let inTransit = 0;
    let delivered = 0;
    for (const r of visible.rows) {
      const b = statusFor(r.status).bucket;
      if (b === "dispatched" || b === "in_transit") inTransit += 1;
      if (b === "delivered" || b === "invoiced") delivered += 1;
    }
    return { inTransit, delivered };
  }, [visible.rows]);

  const setPageParam = (p: number) => {
    const next = new URLSearchParams(params);
    if (p <= 0) next.delete("page");
    else next.set("page", String(p));
    setParams(next, { replace: true });
  };
  const setStatusChip = (s: StatusTab) => {
    const next = new URLSearchParams(params);
    if (s === "all") next.delete("status");
    else next.set("status", s);
    next.delete("page");
    setParams(next, { replace: true });
  };
  const setDateWindow = (w: { from: string; to: string; dateBy: DoDateBy }) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of [["from", w.from], ["to", w.to]] as const) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (w.dateBy === "do") next.set("dateBy", "do");
    else next.delete("dateBy");
    next.delete("page");
    setParams(next, { replace: true });
  };
  const setView = (v: "table" | "cards") => {
    const next = new URLSearchParams(params);
    if (v === "table") next.delete("view");
    else next.set("view", v);
    setParams(next, { replace: true });
  };
  const setSearch = (q: string) => {
    const next = new URLSearchParams(params);
    if (!q.trim()) next.delete("q");
    else next.set("q", q);
    next.delete("page");
    setParams(next, { replace: true });
  };
  const sortSyncedRef = useRef(false);
  const setSortAndReset = (s: { key: string; dir: "asc" | "desc" } | null) => {
    setSort(s ? `${SORT_COL_MAP[s.key] ?? s.key}:${s.dir}` : undefined);
    if (!sortSyncedRef.current) {
      sortSyncedRef.current = true;
      setSortReady(true);
      return;
    }
    setPageParam(0);
  };
  const funnelSyncedRef = useRef(false);
  const serverFunnelSigRef = useRef("");
  const onColFiltersChange = (colFilters: Record<string, string[] | undefined>) => {
    setRestFiltered(Object.entries(colFilters).some(([key, ticked]) => (key === "so_doc_no" || REST_COLUMNS.has(key)) && (ticked?.length ?? 0) > 0));
    const next = { debtorNames: funnelTicked(colFilters, "debtor_name"), currencies: funnelTicked(colFilters, "currency"), cols: serverConditionCols(colFilters, []) };
    const sig = JSON.stringify(next);
    if (sig === serverFunnelSigRef.current) return;
    serverFunnelSigRef.current = sig;
    setServerFunnels(next);
    if (!funnelSyncedRef.current) { funnelSyncedRef.current = true; return; }
    setPageParam(0);
  };
  const resetLayout = () => {
    setSort(undefined);
    setParams(new URLSearchParams(), { replace: true });
  };
  const filtersActive =
    status !== "all" || view !== "table" || search.trim().length > 0 || !!(dateFrom || dateTo);

  const onPullToRefresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["mfg-delivery-orders"] }),
      queryClient.invalidateQueries({ queryKey: ["mfg-delivery-orders-paged"] }),
    ]);
  };

  const goNewDo = () => navigate("/scm/delivery-orders/new");
  const goFromSo = () => navigate("/scm/delivery-orders/from-so");
  const goDuplicate = () => navigate("/scm/delivery-orders?duplicate=1");
  const goSoList = () => navigate("/scm/sales-orders");
  const goPlanning = () => navigate("/scm/delivery-planning");
  const goEdit = (r: DoRow) => navigate(`/scm/delivery-orders/${r.id}?edit=1`);
  const printDocument = usePrintDocument();
  const goFullPage = (r: DoRow) => navigate(`/scm/delivery-orders/${r.id}`);
  const doAdvance = (r: DoRow) => {
    const step = doAdvanceStep(r.status);
    if (!step) return;
    /* Only DRAFT → Confirm remains (owner 2026-08-21 removed "Mark signed"), so
       there is no delivery-close to warn about here — the driver's Proof-of-
       Delivery screen is what closes a delivery with its signature. */
    updateStatus.mutate(
      { id: r.id, status: step.status },
      { onSuccess: () => setSelected(null) }
    );
  };
  const doConvertToSi = (r: DoRow) => navigate(convertToLink('doToSi', r.id));
  const doConvertToDr = (r: DoRow) => navigate(convertToLink('doToDr', r.id));
  /* Cancel REVERSES STOCK and costs a REASON (owner 2026-09-14) — the detail
     page's own prompt and endpoint, from ./use-do-cancel-action. */
  const doCancelDo = (r: DoRow) => void cancelDo(r.id, r.do_number);
  const setDoHold = (r: DoRow, onHold: boolean) => holdAction(r.id, r.do_number, onHold);
  /* Every predicate here is a SHARED one, not a status list typed at this call
     site. doCountsAsInvoiceable carries the owner's 2026-08-20 ruling that a
     LOADED delivery may be invoiced (「不要拦 —— 人自己知道」);
     doCountsAsDelivered is the same rule the server's returnable-DO picker
     applies (do-line-remaining.ts) — goods still on the lorry never left, so
     nothing can come back; doAdvanceStep supplies the one DRAFT rung.
     THE HOLD IS A SECOND AXIS (mig 0324), ANDed with them rather than folded in:
     those answer "where has this delivery got to", the marker answers "did
     somebody stop it". A held DO's stage is still its real stage. */
  const doContextMenu = deliveryOrderRowMenu<DoRow>({
    open: goFullPage, edit: goEdit, print: printDocument,
    transferToSi: doConvertToSi, transferToDr: doConvertToDr,
    confirm: doAdvance, cancel: doCancelDo, setHold: setDoHold,
    setStatus: (r, status) => updateStatus.mutate({ id: r.id, status }, { onSuccess: () => setSelected(null) }),
    canInvoice: (r) => canWriteDo && !rowIsHeld(r) && doCountsAsInvoiceable(r.status),
    canReturn: (r) => canWriteDo && !rowIsHeld(r) && doCountsAsDelivered(r.status),
    canConfirm: (r) => canWriteDo && !rowIsHeld(r) && doAdvanceStep(r.status) !== null,
    canSetStatus: (r) => canWriteDo && !rowIsHeld(r),
    canCancel: (r) => canWriteDo && doCancellableStatus(r.status),
  });

  const fetchDoBundle = async (row: DoRow): Promise<{ header: unknown; items: unknown[] }> => {
    const bundle = await fetchPrintBundle({ doc: "do", docNo: row.do_number, key: row.id });
    const salesperson = row.ac_agent ?? salespersonNameOf(null, row.salesperson_id, "");
    return { ...bundle, header: { ...(bundle.header as Record<string, unknown>), salesperson } };
  };

  const clearSelection = () => setSelectedIds(new Set());

  const deliverSelectedDos = async (action: PdfAction) => {
    if (exporting) return;
    const chosen = rows.filter((r) => selectedIds.has(r.id));
    if (chosen.length === 0) return;
    try {
      const { generateDeliveryOrderPdf, generateCombinedDeliveryOrderPdf } =
        await import("../../vendor/scm/lib/delivery-order-pdf");
      if (chosen.length === 1) {
        setExporting(true);
        const bundle = await fetchDoBundle(chosen[0]!);
        await generateDeliveryOrderPdf(bundle.header as never, bundle.items as never, { action });
        clearSelection();
        return;
      }
      const how = action !== "save" ? "one" : await askChoice({
        title: `Download ${chosen.length} delivery orders`,
        options: [
          { value: "one", label: "One combined PDF" },
          { value: "many", label: "Separate files", detail: "One PDF per document" },
        ],
      });
      if (how == null) return;
      setExporting(true);
      const bundles: Array<{ header: unknown; items: unknown[] }> = [];
      for (const r of chosen) bundles.push(await fetchDoBundle(r));
      bundles.sort((a, b) => compareDoPrintOrder(a.header as DoPrintHeader, b.header as DoPrintHeader));
      if (how === "one") {
        await generateCombinedDeliveryOrderPdf(bundles as never, {
          fileName: `delivery-orders-${todayMyt()}.pdf`,
          action,
        });
      } else {
        for (const b of bundles)
          await generateDeliveryOrderPdf(b.header as never, b.items as never, { action });
      }
      clearSelection();
    } catch (e) {
      notify({
        title: "PDF generation failed",
        body: e instanceof Error ? e.message : "Something went wrong.",
        tone: "error",
      });
    } finally {
      setExporting(false);
    }
  };
  const batchPrint = usePrintPreview(deliverSelectedDos);

  const columns: Column<DoRow, DoListLine>[] = [
    {
      key: "do_number",
      label: DO_LABELS.docNo,
      // 156, not 132 (owner 2026-07-31, "每次都看不完整"). A px width is a
      // hard cap here — DataTable pins min/max to it and clips with an
      // ellipsis — and "2990-DO-2607-001" measured 109.6px at the old
      // 12.5px/600 system stack, which lands on 133.6 once px-3 adds 24px of
      // padding: 1.6px over the old 132, so EVERY row truncated. Same owner
      // call moved doc numbers to `font-docno` (Plex Sans), which measures
      // 115.3px — 122.8 with a 4-digit tail → 146.8 with padding. 156 clears it.
      // Widening costs no other column: every column pins its own min/max, so
      // the table just scrolls 24px further. Houzs numbers are bare
      // ("DO-2607-001" — companyDocPrefix returns '' for HOUZS), so the 2990
      // prefix is the worst case.
      width: "156px",
      alwaysVisible: true,
      getValue: (r) => r.ac_doc_no ?? r.do_number,
      render: (r) => (
        <span
          className={cn(
            "font-docno text-[12.5px] font-semibold text-ink",
            isCancelledDocStatus(r.status) && "dt-cancel-strike",
          )}
        >
          {r.ac_doc_no ?? r.do_number}
        </span>
      ),
    },
    {
      key: "erp_doc_no", label: DO_LABELS.erpDocNo, width: "156px", defaultHidden: true, disableSort: true,
      getValue: (r) => r.do_number,
      render: (r) => <span className="font-docno text-[12.5px] text-ink-secondary">{r.do_number}</span>,
    },
    {
      key: "do_date",
      label: DO_LABELS.docDate,
      width: "108px",
      exportFormat: "date",
      getValue: (r) => r.do_date,
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{fmtDate(r.do_date)}</span>
      ),
    },
    {
      // Owner 2026-07-31: a DO is BORN FROM a Sales Order, so "Assigned SO" is
      // redundant here — restore the document-flow "From SO" anchor (clickable to
      // the parent SO). The useful cross-doc fact for a shipped DO is its Source
      // PO, in the next column.
      key: "so_doc_no",
      label: transferFromColumnLabel('so'),
      width: "150px",
      disableSort: true,
      /* 2026-08-04: show the SOs this DO's LINES actually draw on, not the
         header label. so_doc_no is set by from-sos to the FIRST pick's SO, so a
         DO merging several SOs displayed one and hid the rest — and two DOs
         then looked like they shipped the same Sales Order while sharing no
         quantity at all. Owner: "为什么一张SO可以开两张DO？？"; the read-only
         split check proved that SO was delivered exactly once.

         Falls back to the header label when a DO has no linked lines (an ad-hoc
         DO legitimately has only the header), so no cell goes blank. */
      getValue: (r) => (r.source_sos?.length ? r.source_sos.join(" ") : r.so_doc_no ?? ""),
      lineValue: (_r, l) => l.so_doc_no,
      render: (r) => {
        const sos = r.source_sos?.length ? r.source_sos : (r.so_doc_no ? [r.so_doc_no] : []);
        return sos.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {sos.map((no: string) => (
              <button
                key={no}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(`/scm/sales-orders/${encodeURIComponent(no)}`);
                }}
                className="font-mono text-[12px] font-semibold text-ink-secondary hover:text-accent hover:underline"
              >
                {no}
              </button>
            ))}
            {r.lines === undefined && <DoRestCell failed={rest.failed} />}
          </span>
        ) : r.lines === undefined ? (
          <DoRestCell failed={rest.failed} />
        ) : (
          <span className="text-[12px] text-ink-muted">—</span>
        );
      },
    },
    {
      // Owner 2026-07-31: which PO the shipped goods actually came from — the
      // durable batch_no = source-PO hard link (GRN-healed), not a guess.
      // "STOCK ADJ" when the goods entered via a PO-less adjustment; "—" only
      // when the ledger says nothing. List cells overflow past a few chips
      // into an in-place "+N" toggle (owner 2026-08-01 scale ruling).
      key: "source_pos",
      label: "Source PO",
      width: "220px",
      disableSort: true,
      getValue: (r) => (r.source_chains?.length
        ? displayChains(r.source_pos ?? [], r.source_chains).map(chainText).join(", ")
        : (r.source_pos ?? []).join(", ")),
      render: (r) => {
        const pos = r.source_pos ?? [];
        if ((r.source_chains?.length ?? 0) > 0) {
          return (
            <span className="flex flex-col items-start gap-1" data-testid="do-list-source">
              <SourceChainChips pos={pos} chains={r.source_chains} />
              {r.source_adj && <StockAdjChip />}
            </span>
          );
        }
        if (pos.length === 0 && !r.source_adj) return <span className="text-[12px] text-ink-muted">—</span>;
        const chips = [
          ...pos.map((po) => (
            <button
              key={po}
              type="button"
              title={sourcePoTitle(po)}
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/scm/purchase-orders?q=${encodeURIComponent(po)}`);
              }}
              className="rounded border border-border-subtle bg-surface-2 px-1.5 py-0.5 font-docno text-[11px] font-semibold text-accent-ink hover:border-accent hover:text-accent"
            >
              {po}
            </button>
          )),
          ...(r.source_adj ? [<StockAdjChip key="adj" />] : []),
        ];
        return <ChipOverflow chips={chips} />;
      },
    },
    {
      key: "invoiced_si_nos",
      label: "Invoiced to",
      width: "150px",
      disableSort: true,
      getValue: (r) => (r.invoiced_si_nos ?? []).join(", "),
      lineValue: (_r, l) => l.invoice_nos.join(", ") || null,
      render: (r) => {
        const sis = r.invoiced_si_nos ?? [];
        const returns = r.return_nos ?? [];
        if (sis.length === 0 && returns.length === 0)
          return <span className="text-ink-muted">—</span>;
        return (
          <div className="flex flex-wrap gap-1">
            {sis.map((n) => (
              <span
                key={n}
                className="rounded bg-primary-soft px-1.5 py-0.5 font-docno text-[11px] font-semibold text-primary-ink"
              >
                {n}
              </span>
            ))}
            {returns.map((n) => (
              <span
                key={n}
                className="rounded bg-warning-bg px-1.5 py-0.5 font-docno text-[11px] font-semibold text-warning-text"
                title="Delivery return"
              >
                {n}
              </span>
            ))}
          </div>
        );
      },
    },
    {
      key: "debtor_name",
      label: DO_LABELS.debtorName,
      getValue: (r) => r.debtor_name,
      filterSeedValues: customerNames,
      render: (r) => (
        <span className="text-[13px] font-semibold text-ink">
          {r.debtor_name || "—"}
        </span>
      ),
    },
    {
      key: "delivery_date",
      label: DO_LABELS.deliveryDate,
      width: "128px",
      exportFormat: "date",
      getValue: (r) => r.customer_delivery_date ?? "",
      lineValue: (_r, l) => l.delivery_date,
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">
          {fmtDate(r.customer_delivery_date)}
        </span>
      ),
    },
    {
      key: "customer_deliver_by_date",
      label: DELIVER_BEFORE_LABEL,
      width: "128px",
      disableSort: true,
      exportFormat: "date",
      getValue: (r) => r.customer_deliver_by_date ?? "",
      render: (r) => (
        <DeliverBeforeText
          value={r.customer_deliver_by_date}
          late={isAfterDeliverBefore(r.customer_delivery_date, r.customer_deliver_by_date)}
          className="text-[12.5px]"
          toneClassName="text-ink-secondary"
        />
      ),
    },
    {
      key: "driver",
      label: "Driver",
      width: "128px",
      disableSort: true,
      getValue: (r) => r.driver_name ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">
          {r.driver_name || "—"}
        </span>
      ),
    },
    {
      key: "reference",
      label: "Ref No.",
      width: "132px",
      disableSort: true,
      getValue: (r) => refOf(r),
      render: (r) => (
        <span className="font-mono text-[12px] text-ink-secondary">{refOf(r)}</span>
      ),
    },
    {
      key: "status",
      label: "Status",
      width: "116px",
      className: "dt-cancel-keep",
      getValue: (r) => r.status,
      exportValue: (r) => doStatusWord(r.status, r.on_hold ?? null),
      render: (r) => {
        const st = statusFor(r.status);
        return <StatusWithHold tone={st.tone} label={st.label} row={r} />;
      },
    },
    /* Hidden by default: a delivery order file goes to drivers, 3PLs and
       customers, so it carries no amount unless someone picks the column
       (owner 2026-09-15). */
    moneyColumn<DoRow, DoListLine>({ key: "amount", label: "Amount", width: "128px", defaultHidden: true, strong: true, sen: (r) => r.local_total_sen }),
    ...(canFinance ? doChargeColumns<DoRow>() : []),
    {
      key: "currency", label: DO_LABELS.currency, width: "96px", defaultHidden: true, disableSort: true,
      getValue: (r) => r.currency,
      render: (r) => <span className="text-[12.5px] text-ink-secondary">{r.currency}</span>,
    },
    {
      key: "salesperson",
      label: DO_LABELS.agent,
      width: "148px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.ac_agent ?? salespersonNameOf(null, r.salesperson_id, ""),
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">
          {r.ac_agent ?? salespersonNameOf(null, r.salesperson_id, "—")}
        </span>
      ),
    },
    {
      key: "sales_location",
      label: "Sales Location",
      width: "120px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.sales_location ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.sales_location || "—"}</span>
      ),
    },
    {
      key: "expected_delivery_at",
      label: "Expected",
      width: "128px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.expected_delivery_at ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">
          {fmtDate(r.expected_delivery_at)}
        </span>
      ),
    },
    {
      key: "branding",
      label: "Branding",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => brandOf(r),
      render: (r) => {
        const b = brandOf(r);
        return (
          <Badge tone={brandTone(b)} variant="soft" size="xs">
            {b}
          </Badge>
        );
      },
    },
    {
      key: "vehicle",
      label: "Vehicle",
      width: "120px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.vehicle ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.vehicle || "—"}</span>
      ),
    },
    {
      key: "phone",
      label: "Phone",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.phone ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{formatPhone(r.phone) || "—"}</span>
      ),
    },
    {
      key: "email",
      label: "Email",
      width: "180px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.email ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.email || "—"}</span>
      ),
    },
    {
      key: "debtor_code",
      label: DO_LABELS.debtorCode,
      width: "120px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.ac_debtor_code ?? r.debtor_code ?? "",
      render: (r) => (
        <span className="font-mono text-[12px] text-ink-secondary">{r.ac_debtor_code ?? r.debtor_code ?? "—"}</span>
      ),
    },
    {
      key: "address1",
      label: "Address 1",
      width: "180px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.address1 ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.address1 || "—"}</span>
      ),
    },
    {
      key: "address2",
      label: "Address 2",
      width: "180px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.address2 ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.address2 || "—"}</span>
      ),
    },
    {
      key: "city",
      label: "City",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.city ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.city || "—"}</span>
      ),
    },
    {
      key: "postcode",
      label: "Postcode",
      width: "100px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.postcode ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.postcode || "—"}</span>
      ),
    },
    {
      key: "customer_state",
      label: "State",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => myStateLabel(r.customer_state),
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{myStateLabel(r.customer_state) || "—"}</span>
      ),
    },
    {
      key: "venue",
      label: "Venue",
      width: "150px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.venue ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.venue || "—"}</span>
      ),
    },
    {
      key: "note",
      label: "Note",
      width: "200px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.note ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.note || "—"}</span>
      ),
    },
    {
      key: "customer_type",
      label: "Customer Type",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.customer_type ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.customer_type || "—"}</span>
      ),
    },
    {
      key: "building_type",
      label: "Building Type",
      width: "130px",
      defaultHidden: true,
      disableSort: true,
      getValue: (r) => r.building_type ?? "",
      render: (r) => (
        <span className="text-[12.5px] text-ink-secondary">{r.building_type || "—"}</span>
      ),
    },
    ...(canFinance ? financeColumns<DoRow, DoListLine>(undefined) : []),
    ...Object.values(doLineColumns<DoRow>()),
  ];

  const statusPillOptions: Array<{ value: StatusTab; label: string }> = (
    [["all", "All"], ["draft", "Draft"], ["loaded", "Confirmed"], ["dispatched", "Loaded"],
     ["in_transit", "In transit"], ["delivered", "Delivered"], ["invoiced", "Invoiced"],
     ["on_hold", "On Hold"], ["cancelled", "Cancelled"]] as Array<[StatusTab, string]>
  ).map(([value, label]) => ({ value, label: `${label} · ${counts[value] ?? 0}` }));

  return (
    <PullToRefresh onRefresh={onPullToRefresh}>
      <div
        className={cn(
          "transition-[padding] duration-200",
          selected ? "md:pr-[540px]" : ""
        )}
      >
      <div className="mb-3 flex items-start justify-between gap-3 md:hidden">
        <div className="min-w-0">
          <h1 data-phone-title="" className="font-display text-[22px] font-extrabold leading-tight tracking-tight text-ink">
            Delivery Orders
          </h1>
          <div className="mt-0.5 text-[12.5px] text-ink-muted">
            {total} order{total === 1 ? "" : "s"} ·{" "}
            <span className="font-money">{fmtRm(revenueSen)}</span>
          </div>
        </div>
      </div>
      <div className="md:hidden">{pageTabs}</div>

      <div className="-mx-4 hidden pb-3 sm:-mx-6 md:block">
        <div className="px-4 sm:px-6">
          <PageHeader
            eyebrow="Supply Chain"
            title="Delivery Orders"
            primaryAction={
              canWriteDo ? (
                <div className="flex items-stretch gap-2">
                  <Button
                    variant="secondary"
                    icon={<ArrowRightLeft size={14} />}
                    onClick={goFromSo}
                  >
                    {transferFromLabel('so')}
                  </Button>
                  <div className="flex items-stretch">
                    <Button
                      variant="primary"
                      icon={<Plus size={14} />}
                      onClick={goNewDo}
                      className="rounded-r-none"
                    >
                      New Delivery Order
                    </Button>
                    <SplitDropdown
                      onFromSo={goFromSo}
                      onDuplicate={goDuplicate}
                    />
                  </div>
                </div>
              ) : undefined
            }
            secondaryActions={[
              { label: "Sales Orders", icon: Wrench, onClick: goSoList },
              { label: "Delivery Planning", icon: Truck, onClick: goPlanning },
              ...(pageTab === "orders" ? [{ label: "Packing Lists", icon: PackageCheck, onClick: () => setPageTab("packing") }] : []),
            ]}
          />

          {pageTabs}
          {pageTab === "orders" && <>
          <MrpAsOf status={mrpStatus} className="mb-2" />

          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {/* Every tile describes the rows ON SCREEN and says so while a
                column funnel narrows them (owner 2026-08-13). The count tiles
                switch SOURCE, not just wording: the server's counts are right
                until a client-side funnel hides part of the page, at which
                point they contradict the table beneath them. */}
            <StatCard
              pending={statsPending} failed={statsFailed} onRetry={() => void refetch()}
              label="Total DOs"
              value={(visible.filtered ? visible.rows.length : total).toLocaleString("en-MY")}
              subtitle={visible.filtered ? "Filtered · shown below" : "All matching orders"}
              rail="bg-primary"
              active
            />
            <StatCard
              pending={statsPending} failed={statsFailed} onRetry={() => void refetch()}
              label="Revenue"
              value={fmtRm(revenueSen)}
              subtitle={visible.filtered ? "Filtered · sum shown below" : "Sum on this page"}
              rail="bg-accent"
            />
            <StatCard
              pending={statsPending} failed={statsFailed} onRetry={() => void refetch()}
              label="In transit"
              value={(visible.filtered
                ? visibleBucketCounts.inTransit
                : counts.dispatched + counts.in_transit
              ).toLocaleString("en-MY")}
              subtitle={visible.filtered ? "En route · filtered" : "Loaded · en route"}
              tone="warning"
              rail="bg-accent-bright"
            />
            <StatCard
              pending={statsPending} failed={statsFailed} onRetry={() => void refetch()}
              label="Delivered"
              value={(visible.filtered
                ? visibleBucketCounts.delivered
                : counts.delivered + counts.invoiced
              ).toLocaleString("en-MY")}
              subtitle={
                visible.filtered ? "Delivered · filtered" : "Delivered · including invoiced"
              }
              tone="success"
              rail="bg-synced"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <FilterPills
              options={statusPillOptions}
              value={status}
              onChange={(v) => setStatusChip(v)}
            />
            <DoDateFilter from={dateFrom} to={dateTo} dateBy={dateBy} onChange={setDateWindow} />
            <div className="flex-1" />
            <ViewToggle value={view} onChange={setView} />
          </div>
          </>}
        </div>
      </div>

      {pageTab === "packing" ? <DoPackingListsView /> : <>

      <div className="sticky top-0 z-10 -mx-4 mb-3 bg-bg/95 px-4 py-2 backdrop-blur-sm md:hidden">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search DO, customer, phone, driver…"
          className="h-10 w-full rounded-lg border border-border bg-surface px-3.5 text-[14px] text-ink outline-none transition-colors placeholder:text-ink-muted focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
        <SearchProgress active={searchTransition.isSearching} label={searchTransition.statusText} className="mt-1.5" />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 md:hidden">
        <FilterPills
          options={statusPillOptions}
          value={status}
          onChange={(v) => setStatusChip(v)}
        />
        <DoDateFilter from={dateFrom} to={dateTo} dateBy={dateBy} onChange={setDateWindow} />
      </div>

      <div className="md:hidden">
        {error ? (
          <ListErrorPanel message={(error as Error).message} />
        ) : searchTransition.resultsAreStale ? (
          <SearchPendingPanel label={searchTransition.statusText} />
        ) : (
          <CardsGrid rows={rows} onOpen={(r) => setSelected(r)} />
        )}
        {!searchTransition.resultsAreStale && <div className="pb-24">
          <ListPager
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPageParam}
            onPageSizeChange={(n) => { setPageSize(n); setPageParam(0); }}
          />
        </div>}
      </div>

      <div className="hidden md:block">
        {view === "table" ? (
          <>
            {selectedIds.size > 0 && !searchTransition.resultsAreStale && (
              <div className="mb-3 flex items-center gap-3 rounded-lg border border-primary/40 bg-primary-soft px-4 py-2.5 shadow-stone">
                <span className="text-[13px] font-semibold text-ink">
                  {selectedIds.size} selected
                </span>
                <span className="text-ink-muted">·</span>
                <span className="text-[12px] text-ink-secondary">
                  Combine into one PDF or download separately.
                </span>
                <div className="flex-1" />
                <Button
                  variant="primary"
                  icon={<Printer size={14} />}
                  disabled={exporting}
                  onClick={batchPrint.openPreview}
                >
                  {exporting ? "Exporting…" : "Export PDF"}
                </Button>
                <PrintPreviewBatchModal
                  open={batchPrint.open}
                  onClose={batchPrint.close}
                  docTitle="Delivery Orders"
                  docNos={rows.filter((r) => selectedIds.has(r.id)).map((r) => r.do_number)}
                  {...batchPrint.handlers}
                />
                <Button
                  variant="ghost"
                  disabled={exporting}
                  onClick={clearSelection}
                >
                  Clear
                </Button>
              </div>
            )}
            {rest.failed && (
              <div role="alert" className="mb-3 flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-2.5 text-[13px] text-ink">
                <span>Source PO, invoice and item columns could not be loaded.</span>
                <Button variant="ghost" onClick={() => void rest.retry()}>Try again</Button>
              </div>
            )}
            <DataTable<DoRow, DoListLine>
              tableId="delivery-orders-v2"
              rows={rows}
              onFilteredRowsChange={visible.onFilteredRowsChange}
              onColFiltersChange={onColFiltersChange}
              loading={listLoading}
              error={error ? (error as Error).message ?? "Failed to load" : null}
              columns={doRestAware(columns, REST_COLUMNS, rest.failed)}
              getRowKey={(r) => r.id}
              getRowClassName={(r) =>
                isCancelledDocStatus(r.status) ? "dt-row-cancelled" : undefined
              }
              onRowClick={(r) => setSelected(r)}
              expandable={{
                render: (r) => <DoLinesExpansion doId={r.id} />,
                rowKey: (r) => r.id,
              }}
              selection={{
                selectedIds,
                onToggle: (id) =>
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  }),
                onToggleAll: (keys, allSelected) =>
                  setSelectedIds((prev) => {
                    const next = new Set(prev);
                    if (allSelected) for (const k of keys) next.delete(k);
                    else for (const k of keys) next.add(k);
                    return next;
                  }),
              }}
              contextMenu={doContextMenu}
              documentLabel="Delivery Orders"
              layoutPresets={DO_LAYOUT_PRESETS}
              /* The ONE Export (owner 2026-09-15): every delivery order the tab,
                 search and sort match, not the page; one row per line; the
                 visible columns, funnels and sort. */
              exportLines={{
                fetchRows: () => fetchDoExportRows<DoRow>({ status: apiStatus, q: debouncedSearch, sort, from: dateFrom || undefined, to: dateTo || undefined, dateBy, ...serverFunnels }),
                linesOf: (r) => r.lines ?? [],
                sheetName: "Delivery Orders",
                onError: (e) => void notify({ title: "Export failed", body: e.message || "The export could not be completed.", tone: "error" }),
              }}
              exportName="delivery-orders"
              serverSort
              onSortChange={setSortAndReset}
              emptyLabel={
                filtersActive
                  ? "No delivery orders match — try Reset layout to clear filters."
                  : "No delivery orders yet."
              }
              search={{
                value: search,
                onChange: setSearch,
                placeholder: "Search DO no, customer, phone, driver, ref…",
                debounceMs: 0,
                searching: searchTransition.isSearching,
                countPending: isLoading || isPlaceholderData || Boolean(error) || searchTransition.resultsAreStale,
                scope: "server",
                totalRecords: total,
              }}
              resetFilters={{
                active: filtersActive,
                onReset: resetLayout,
                label: "Reset layout",
              }}
            />
            {!searchTransition.resultsAreStale && <ListPager
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPageParam}
              onPageSizeChange={(n) => { setPageSize(n); setPageParam(0); }}
            />}
          </>
        ) : (
          <>
            <div className="mb-3 flex items-center justify-between">
              <div className="flex flex-1 items-center gap-2">
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search DO no, customer, phone, driver, ref…"
                  className="h-9 max-w-[320px] flex-1 rounded-md border border-border bg-surface px-3.5 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-muted focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
                <SearchProgress active={searchTransition.isSearching} />
                {filtersActive && (
                  <button
                    type="button"
                    onClick={resetLayout}
                    className="text-[12px] font-semibold text-primary hover:underline"
                  >
                    Reset layout
                  </button>
                )}
              </div>
            </div>
            {error ? (
              <ListErrorPanel message={(error as Error).message} />
            ) : searchTransition.resultsAreStale ? (
              <SearchPendingPanel label={searchTransition.statusText} />
            ) : <><CardsGrid rows={rows} onOpen={(r) => setSelected(r)} />
            <ListPager
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPageParam}
              onPageSizeChange={(n) => { setPageSize(n); setPageParam(0); }}
            /></>}
          </>
        )}
      </div>
      </>}
      </div>

      <DetailDrawer
        row={selected}
        onClose={() => setSelected(null)}
        onOpenFull={() => selected && goFullPage(selected)}
        onEdit={() => selected && goEdit(selected)}
        onPrint={() => selected && printDocument(deliveryOrderPrintChain(selected).own)}
        onAdvance={() => selected && doAdvance(selected)}
        onConvertToSi={() => selected && doConvertToSi(selected)}
        canWrite={canWriteDo}
        salespersonName={
          selected ? salespersonNameOf(null, selected.salesperson_id) : "—"
        }
      />
    </PullToRefresh>
  );
}

export default MfgDeliveryOrdersListV2;
