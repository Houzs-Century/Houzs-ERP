
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useDocumentFlow } from "../../vendor/scm/lib/flow-queries";
import { scmListReturnTo } from "../../lib/scmListReturn";
import {
  ArrowLeft,
  History,
  Printer,
  XCircle,
  Edit3,
  Warehouse,
  CircleDot,
  Phone as PhoneIcon,
  MoreHorizontal,
  CheckCircle2,
  Receipt,
  Share2,
  Undo2,
  X as XIcon,
} from "lucide-react";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { DoCrewAssign, type DoCrewSnapshot } from "./DoCrewAssign";
import { doCourierLockReason, postageCancelReason, postageStatusReason } from "../../vendor/shared/do-header-lock";
import { NextStepNote } from "../../components/NextStepNote";
import {
  doAdvanceBlockReason,
  doAdvanceStep,
  siTransferBlockReason,
} from "../../vendor/scm/lib/do-next-step";
import { DataTable, type Column } from "../../components/DataTable";
import { DATA_TABLE_LAYOUT_FAMILIES } from "../../components/dataTableLayoutFamilies";
import { CommittedBatchCell } from "../../components/DocumentLinesExpansion";
import { SourceChainChips } from "../../components/SourceChainChips";
import type { SourceChain } from "../../lib/sourceChain";
import { DoLinePhotoStrip } from "../../components/scm-v2/DoLinePhotoStrip";
import {
  DetailGrid,
  DetailMain,
  DetailAside,
  Section,
} from "../../components/DetailLayout";
import {
  useMfgDeliveryOrderDetail,
  useUpdateMfgDeliveryOrderStatus,
  useRevertMfgDeliveryOrder,
  useUpdateMfgDeliveryOrderItem,
  useSalesOrderPayments,
} from "../../vendor/scm/lib/delivery-order-queries";
import { useRacks } from "../../vendor/scm/lib/warehouse-queries";
import { useWarehouses } from "../../vendor/scm/lib/inventory-queries";
import { warehouseLabel } from "../../vendor/scm/lib/warehouse-label";
import { useSetBreadcrumbs } from "../../hooks/useBreadcrumbs";
import { DoProofOfDeliveryCard, doIsDelivered } from "./DoProofOfDeliveryCard";
import { DoEarlierPodAttempts } from "../../components/scm-v2/DoEarlierPodAttempts";
import { DoDeliveryIssuesCard } from "../../components/scm-v2/DeliveryIssuesCard";
import { ConsignmentSourceCard } from "../../vendor/scm/components/ConsignmentSourceCard";
import { useStaffLookup } from "../../hooks/useStaffLookup";
import { useNotify } from "../../vendor/scm/components/NotifyDialog";
import { usePrompt } from "../../vendor/scm/components/PromptDialog";
import { useDoRelationshipMap } from "./sales-doc-relationship-map";
import { useDoCancelAction } from "./use-do-cancel-action";
import {
  DocumentRelationshipMapModal,
  DocumentChoiceDialog,
  ModalOverlay,
} from "../../components/scm-v2/DocumentRelationshipMapModal";
import {
  PrintPreviewModal,
  useOpenPrintPreviewFromUrl,
  type PrintPreviewRow,
} from "../../components/scm-v2/PrintPreviewModal";
import type { PdfAction } from "../../vendor/scm/lib/pdf-common";
import { cn } from "../../lib/utils";
import { DELIVER_BEFORE_LABEL, isAfterDeliverBefore } from "../../vendor/scm/lib/deliver-before";
import { DeliverBeforeText } from "../../vendor/scm/components/DeliverBeforeText";
import { convertToLink, transferToLabel } from "../../lib/convertScope";
import { buildVariantSummary, fmtDate, orderLineIdentity, fmtQty } from "@2990s/shared";
import { formatPhone } from "@2990s/shared/phone";
import { useAuth } from "../../auth/AuthContext";
import { canOperateDeliveryOrders, canRevertDelivery } from "../../auth/salesAccess";
import { DO_SHIPPED_STATES, doHasArrived } from '../../vendor/shared/do-shipped-states';
import { HoldChip, type HoldFields } from "../../vendor/scm/components/HoldChip";
import { customerRefOf } from '../../../../shared/src/lib/customer-ref';
import { doHeaderRemarks, doLineScreenText } from '../../../../shared/src/lib/do-line-facts';

import { DocumentHistoryDrawer } from "./DocumentHistoryDrawer";
import { isFocLine } from '../../vendor/scm/lib/foc-line';
import { CollectedOnOrderCard } from "../../vendor/scm/components/CollectedOnOrderCard";
import { rackHeading, shortRackLabels } from "../../vendor/scm/lib/rack-label";

type DoLifecycle = "shipped" | "invoiced" | "returned";

type DoHeader = HoldFields & {
  courier_lock?: string | null;
  delivery_type?: string | null;
  id: string;
  do_number: string;
  so_doc_no: string | null;
  status: string;
  do_date: string;
  expected_delivery_at: string | null;
  customer_delivery_date: string | null;
  customer_deliver_by_date?: string | null;
  debtor_code: string | null;
  debtor_name: string;
  salesperson_id: string | null;
  salesperson_name?: string | null;
  agent: string | null;
  branding: string | null;
  venue: string | null;
  ref: string | null;
  customer_so_no: string | null;
  po_doc_no: string | null;
  sales_location: string | null;
  /* The branch that shipped it — the canonical binding beside the free-text
     `sales_location` snapshot. Owner ruling 2026-09-07: header, not per line. */
  warehouse_id: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  postcode: string | null;
  customer_state: string | null;
  customer_country: string | null;
  customer_type: string | null;
  building_type: string | null;
  phone: string | null;
  email: string | null;
  driver_id: string | null;
  driver_name: string | null;
  driver_ic: string | null;
  driver_phone: string | null;
  vehicle: string | null;
  note: string | null;
  notes: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  emergency_contact_relationship: string | null;
  signature_data?: string | null;
  pod_r2_key?: string | null;
  departure_at?: string | null;
  arrival_at?: string | null;
  delivered_at?: string | null;
  pod_lat?: number | null;
  pod_lng?: number | null;
  lifecycle_state?: DoLifecycle;
  currency: string;
  created_at?: string;
  created_by?: string | null;
  issued_by_name?: string | null;
  local_total_sen?: number | null;
  total_cost_sen?: number | null;
  total_margin_sen?: number | null;
  margin_pct_basis?: number | null;
  mattress_sofa_sen?: number | null;
  bedframe_sen?: number | null;
  accessories_sen?: number | null;
  others_sen?: number | null;
  service_sen?: number | null;
  mattress_sofa_cost_sen?: number | null;
  bedframe_cost_sen?: number | null;
  accessories_cost_sen?: number | null;
  others_cost_sen?: number | null;
  service_cost_sen?: number | null;
};

type DoItem = {
  id: string;
  item_code: string;
  description: string | null;
  description2: string | null;
  uom: string;
  qty: number;
  unit_price_sen?: number;
  cancelled?: boolean;
  item_group?: string;
  variants?: Record<string, unknown> | null;
  rack_id?: string | null;
  racks?: string[];
  rack_suggested?: boolean;
  source_state?: 'locked' | 'worked_out' | null;
  /* Owner 2026-12-02: where the goods came from — the PO chips the ledger trace
     decided, and the document chain (PO / adjustment / stock take, GRN, transfer,
     return) behind them. */
  source_pos?: string[];
  source_chains?: SourceChain[];
  source_adj?: boolean;
  so_remark?: string | null;
  so_po_numbers?: string[];
  notes?: string | null;
  warehouse_id?: string | null;
  /* Mig 0230 — the incoming PO batch this line committed to at DO creation
     (ship-before-arrival). The hard-from-DO anchor (Decision, docs/modules/
     purchase-order.md 2026-08-06); returned by the detail GET's ITEM columns.
     Display-only here — rendered as an anchored CommittedBatchCell chip. */
  committed_po_batch_no?: string | null;
  /* Mig 20260828T0746 — R2 photo keys carried from the source SO line on
     convert (owner 2026-08-10: 送货时照片要跟着 line). Returned by the detail
     GET's ITEM columns; rendered read-only via DoLinePhotoStrip. */
  photo_urls?: string[];
  /* Mig 20260907T2340 — AutoCount shipped an item code the named sales order
     does not carry (the warehouse substituted the product at dispatch). The row
     deliberately carries NO so_item_id, so this flag is the only thing that
     tells it apart from an ordinary ad-hoc line. Owner ruling 2026-09-07. */
  ac_substituted?: boolean;
  line_delivery_date?: string | null;
  line_delivery_date_overridden?: boolean | null;
};


// The DO document is quantity-only for customers. The centi money formatter
// (fmtMoneySen) that fed the finance-gated Totals·Margin card is gone with
// that card (owner 2026-07-17) — the DO detail renders no money figures.

const refOf = (h: DoHeader): string => customerRefOf(h) || "—";

const soOf = (h: DoHeader): string => h.so_doc_no || "—";

const brandOf = (h: DoHeader): string => h.branding || "—";

type Effective = "draft" | "shipped" | "invoiced" | "returned" | "cancelled";
const effectiveOf = (h: DoHeader): Effective => {
  const s = (h.status || "").toUpperCase();
  if (s === "CANCELLED") return "cancelled";
  if (s === "DRAFT") return "draft";
  if (h.lifecycle_state === "returned") return "returned";
  if (h.lifecycle_state === "invoiced") return "invoiced";
  return "shipped";
};

const EFFECTIVE_TONE: Record<
  Effective,
  { tone: "success" | "warning" | "error" | "neutral"; label: string; blurb: string }
> = {
  draft: {
    tone: "warning",
    label: "Draft",
    blurb: "Draft · not yet shipped",
  },
  shipped: {
    tone: "warning",
    label: "Ready to dispatch",
    blurb: "Scheduled · goods on the road",
  },
  invoiced: {
    tone: "success",
    label: "Invoiced",
    blurb: "Invoiced · SI issued",
  },
  returned: {
    tone: "error",
    label: "Returned",
    blurb: "Returned · goods came back",
  },
  cancelled: {
    tone: "error",
    label: "Cancelled",
    blurb: "Cancelled · no further action",
  },
};

// Fine-grained stage label — kept for the sticky header Badge so ops sees
// the exact stored status (Confirmed / Loaded / In transit / Signed / …)
// even when the effective bucket collapses to "shipped".
//
// DISPATCHED reads "Loaded" since 2026-08-26 (owner), matching status-pill.ts.
// It said "Dispatched" here and "Shipped" everywhere else — the same stored
// value under two words on two screens — and neither of them was what the step
// means on the three-scan flow: DISPATCHED is the pallet ON the lorry, and
// departure is IN_TRANSIT. The stored value is untouched.
const STAGE_LABEL: Record<string, string> = {
  DRAFT: "Draft",
  LOADED: "Confirmed",
  DISPATCHED: "Loaded",
  IN_TRANSIT: "In transit",
  SIGNED: "Signed",
  DELIVERED: "Delivered",
  INVOICED: "Invoiced",
  RETURNED: "Returned",
  CANCELLED: "Cancelled",
};

const initialsOf = (name: string | null | undefined): string => {
  if (!name) return "—";
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join("") || "—"
  );
};

const shipTo = (h: DoHeader): string[] =>
  [
    h.address1,
    h.address2,
    [h.city, h.postcode].filter(Boolean).join(" "),
    [h.customer_state, h.customer_country].filter(Boolean).join(", "),
  ].filter((s): s is string => !!s && s.trim().length > 0);


function Field({
  label,
  value,
  muted,
  mono,
  accent,
}: {
  label: string;
  value: ReactNode;
  muted?: boolean;
  mono?: boolean;
  accent?: boolean;
}) {
  return (
    <div>
      <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
        {label}
      </div>
      <div
        className={cn(
          "mt-1 text-[14px] font-semibold leading-snug",
          muted ? "text-ink-muted" : accent ? "text-accent-ink" : "text-ink",
          mono && "font-mono"
        )}
      >
        {value}
      </div>
    </div>
  );
}


function AsideCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 shadow-stone">
      <div className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        {title}
      </div>
      {children}
    </div>
  );
}

// ─── Totals · Margin card — REMOVED (owner 2026-07-17) ─────────────────────
// The Revenue / Cost / Margin / Margin% aside card is gone from the DO document
// view for EVERYONE; costing moves to the separate Finance "Fulfillment
// Costing" module. The customer-facing totals are untouched.

function SourceRackCard({
  items,
  doId,
  locked,
  notify,
}: {
  items: DoItem[];
  doId: string;
  locked: boolean;
  notify: ReturnType<typeof useNotify>;
}) {
  const racksQ = useRacks();
  const updateItem = useUpdateMfgDeliveryOrderItem();
  const racksByWh = useMemo(() => {
    const m = new Map<string, { id: string; rack: string }[]>();
    for (const r of racksQ.data?.racks ?? []) {
      const arr = m.get(r.warehouse_id) ?? [];
      arr.push({ id: r.id, rack: r.rack });
      m.set(r.warehouse_id, arr);
    }
    return m;
  }, [racksQ.data]);

  const lines = items.filter(
    (l) => l.warehouse_id && (racksByWh.get(l.warehouse_id)?.length ?? 0) > 0
  );
  if (lines.length === 0) return null;

  const pick = (l: DoItem, rackId: string) => {
    updateItem.mutate(
      { id: doId, itemId: l.id, rackId: rackId || null },
      {
        onError: (e) =>
          notify({
            title: "Could not set source rack",
            body: e instanceof Error ? e.message : "Something went wrong.",
            tone: "error",
          }),
      }
    );
  };

  return (
    <AsideCard title="Source racks">
      <p className="mb-3 text-[11.5px] leading-snug text-ink-muted">
        {locked
          ? "This DO has shipped — stock was taken off these racks on dispatch."
          : "Pick which rack each line ships from. Applied when the DO is dispatched; leave on Auto to pull from the rack already holding it."}
      </p>
      <div className="space-y-3">
        {lines.map((l) => {
          const whRacks = racksByWh.get(l.warehouse_id as string) ?? [];
          return (
            <div key={l.id} className="border-b border-border-subtle pb-3 last:border-b-0 last:pb-0">
              <div className="truncate text-[12.5px] font-semibold text-ink">
                {l.description || l.item_code}
              </div>
              <div className="mb-1.5 text-[11px] text-ink-muted">
                {(l.racks?.length ?? 0) > 0 ? `${rackHeading("On rack", Boolean(l.rack_suggested))}: ${shortRackLabels(l.racks).join(", ")}` : "Not yet placed on a rack"}
                {(l.racks?.length ?? 0) > 0 && l.source_state === "locked" && " · locked at dispatch"}
                {(l.racks?.length ?? 0) > 0 && l.source_state === "worked_out" && " · worked out"}
              </div>
              <select
                className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-[12.5px] text-ink disabled:opacity-60"
                value={l.rack_id ?? ""}
                disabled={locked || updateItem.isPending}
                onChange={(e) => pick(l, e.target.value)}
              >
                <option value="">Auto — rack holding it</option>
                {whRacks.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.rack}
                  </option>
                ))}
              </select>
            </div>
          );
        })}
      </div>
    </AsideCard>
  );
}

function KeyDateRow({ k, v, muted }: { k: string; v: ReactNode; muted?: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-border-subtle py-2 last:border-b-0">
      <span className="text-[12.5px] text-ink-muted">{k}</span>
      <span
        className={cn(
          "text-[13px] font-semibold",
          muted ? "text-ink-muted" : "text-ink"
        )}
      >
        {v}
      </span>
    </div>
  );
}

function PersonRow({
  initials,
  name,
  role,
  tone = "accent",
}: {
  initials: string;
  name: string;
  role: string;
  tone?: "accent" | "neutral";
}) {
  return (
    <div className="flex items-center gap-3 border-b border-border-subtle py-3 last:border-b-0">
      <span
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[12px] font-bold",
          tone === "accent"
            ? "bg-accent-soft text-accent-ink"
            : "bg-border-subtle text-ink-secondary"
        )}
      >
        {initials}
      </span>
      <div className="min-w-0">
        <div className="truncate text-[13px] font-semibold text-ink">{name}</div>
        <div className="truncate text-[11.5px] text-ink-muted">{role}</div>
      </div>
    </div>
  );
}

type ActivityDot = "success" | "primary" | "muted";
const DOT_CLS: Record<ActivityDot, string> = {
  success: "bg-synced",
  primary: "bg-primary",
  muted: "bg-border-strong",
};
function ActivityRow({
  title,
  meta,
  dot,
  isLast,
}: {
  title: string;
  meta: string;
  dot: ActivityDot;
  isLast?: boolean;
}) {
  return (
    <div className="flex gap-3 pb-3.5">
      <div className="flex flex-col items-center">
        <span className={cn("mt-1 h-2 w-2 rounded-full", DOT_CLS[dot])} />
        {!isLast && <span className="mt-1 w-[2px] flex-1 bg-border-subtle" />}
      </div>
      <div className="min-w-0">
        <div className="text-[12.5px] font-semibold text-ink">{title}</div>
        <div className="mt-0.5 text-[11px] text-ink-muted">{meta}</div>
      </div>
    </div>
  );
}


function DeliveryStatusCard({
  header,
  totalQty,
  shipFrom,
}: {
  header: DoHeader;
  totalQty: number;
  shipFrom: string | null;
}) {
  const eff = effectiveOf(header);
  const t = EFFECTIVE_TONE[eff];
  return (
    <div className="rounded-lg bg-sidebar px-5 py-5 text-sidebar-ink shadow-stone">
      <div className="font-mono text-[10px] font-semibold uppercase tracking-brand text-sidebar-ink-muted">
        Delivery status
      </div>
      <div className="mt-2 font-display text-[22px] font-bold leading-tight tracking-tight text-white">
        {t.label}
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <span
          className={cn(
            "h-2 w-2 rounded-full",
            t.tone === "success"
              ? "bg-synced"
              : t.tone === "warning"
                ? "bg-accent-bright"
                : t.tone === "error"
                  ? "bg-err"
                  : "bg-sidebar-ink-muted"
          )}
        />
        <span className="text-[12.5px] text-sidebar-ink-muted">
          {header.customer_delivery_date
            ? `Scheduled ${fmtDate(header.customer_delivery_date)}`
            : header.expected_delivery_at
              ? `Expected ${fmtDate(header.expected_delivery_at)}`
              : "Not yet scheduled"}
        </span>
      </div>

      <div className="mt-4 space-y-2.5 border-t border-white/10 pt-4">
        <div className="flex items-center justify-between">
          <span className="text-[12.5px] text-sidebar-ink-muted">Total items</span>
          <span className="font-money text-[14px] font-bold text-white">
            {totalQty}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[12.5px] text-sidebar-ink-muted">Warehouse</span>
          <span className="text-[13px] font-semibold text-sidebar-ink">
            {shipFrom || "—"}
          </span>
        </div>
      </div>
    </div>
  );
}


function DriverSubCard({ header }: { header: DoHeader & { id: string; crew?: (DoCrewSnapshot & { helper_1_name?: string | null; helper_2_name?: string | null; lorry_plate?: string | null }) | null } }) {
  const [editing, setEditing] = useState(false);
  const canAssign = header.status.toUpperCase() !== "CANCELLED";
  const helpersText = [header.crew?.helper_1_name, header.crew?.helper_2_name].filter(Boolean).join(", ");
  return (
    <div className="mt-4 rounded-lg border border-border-subtle bg-surface-2 px-4 py-4">
      <div className="mb-3 flex items-center justify-between font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-secondary">
        <span>Driver</span>
        {canAssign && !editing && (
          <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
            {header.driver_name || header.crew?.lorry_plate ? "Change crew" : "Assign crew"}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-4">
        <Field label="Driver name" value={header.driver_name || "Unassigned"} muted={!header.driver_name} />
        <Field label="IC number" value={header.driver_ic || "—"} mono={!!header.driver_ic} muted={!header.driver_ic} />
        <Field
          label="Phone"
          value={formatPhone(header.driver_phone) || "—"}
          mono={!!header.driver_phone}
          muted={!header.driver_phone}
        />
        <Field label="Vehicle" value={header.crew?.lorry_plate || header.vehicle || "—"} mono={!!(header.crew?.lorry_plate || header.vehicle)} muted={!(header.crew?.lorry_plate || header.vehicle)} />
        <Field label="Helpers" value={helpersText || "—"} muted={!helpersText} />
      </div>
      {editing && <DoCrewAssign doId={header.id} driverId={header.driver_id} crew={header.crew ?? null} onClose={() => setEditing(false)} />}
    </div>
  );
}







export function DeliveryOrderDetailV2() {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const detail = useMfgDeliveryOrderDetail(id ?? null);
  const updateStatus = useUpdateMfgDeliveryOrderStatus();
  const { nameOf: salespersonNameOf } = useStaffLookup();
  const notify = useNotify();
  const askPrompt = usePrompt();
  const { cancelDo, isPending: cancelPending } = useDoCancelAction();
  const revert = useRevertMfgDeliveryOrder();
  const { user, can, pageAccess } = useAuth();
  const canWriteDo = canOperateDeliveryOrders(user, can, pageAccess);
  /* Ship-from branch. The header's own warehouse_id is the canonical binding
     (it is also step 2 of resolveDoLineWarehouses, the answer for any line with
     no SO line behind it); `sales_location` is the free-text snapshot kept
     beside it. Labelled through the SHARED warehouseLabel rule — code first,
     then name — so this reads byte-identical to the SO header and the PDF.
     Owner ruling 2026-09-07: the delivery location lives on the header. */
  const warehousesQ = useWarehouses();

  const deliveryOrder =
    (detail.data as { deliveryOrder?: DoHeader } | undefined)?.deliveryOrder ??
    null;
  const items: DoItem[] =
    ((detail.data as { items?: DoItem[] } | undefined)?.items ?? []).filter(
      (l) => !l.cancelled
    );

  const totalQty = useMemo(
    () => items.reduce((sum, l) => sum + Number(l.qty ?? 0), 0),
    [items]
  );
  const shipFromLabel: string | null = deliveryOrder
    ? warehouseLabel((warehousesQ.data ?? []).find((w) => w.id === deliveryOrder.warehouse_id) ?? null)
      || deliveryOrder.sales_location
      || null
    : null;

  useSetBreadcrumbs([
    { label: "Delivery Orders", to: "/scm/delivery-orders" },
    { label: deliveryOrder?.do_number ?? id ?? "Delivery Order" },
  ]);

  const [modal, setModal] = useState<"relmap" | "print" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeModal = () => setModal(null);
  const openPrintPreview = useCallback(() => setModal("print"), []);
  useOpenPrintPreviewFromUrl(openPrintPreview, !!deliveryOrder);

  const eff = deliveryOrder ? effectiveOf(deliveryOrder) : null;
  const stageLabel = deliveryOrder
    ? STAGE_LABEL[(deliveryOrder.status || "").toUpperCase()] ??
      deliveryOrder.status
    : "";
  const badgeTone = eff ? EFFECTIVE_TONE[eff].tone : "neutral";

  const foldedNote = useMemo(
    () => doHeaderRemarks({ note: deliveryOrder?.note, notes: deliveryOrder?.notes }).join("\n") || null,
    [deliveryOrder?.note, deliveryOrder?.notes]
  );

  /* What the ORDER has collected. Owner 2026-09-12: the money taken on the
     sales order must be visible on the documents that come out of it, and this
     page showed nothing at all. Read-only — carry means SHOW, not re-enter, and
     the order stays the one place a payment is taken (docs/bugs/0850). */
  const soPaymentsQ = useSalesOrderPayments(deliveryOrder?.so_doc_no ?? null);

  const relMapHeader = useMemo(
    () =>
      deliveryOrder
        ? {
            id: deliveryOrder.id,
            do_number: deliveryOrder.do_number,
            so_doc_no: deliveryOrder.so_doc_no,
            po_doc_no: deliveryOrder.po_doc_no,
            customer_so_no: deliveryOrder.customer_so_no,
            ref: deliveryOrder.ref,
          }
        : null,
    [deliveryOrder],
  );
  const {
    nodes: chainNodes,
    onNodeClick: onChainNodeClick,
    pairing: chainPairing,
    stockPaths: chainStockPaths,
    choice: chainChoice,
    closeChoice: closeChainChoice,
    pickChoice: pickChainChoice,
  } = useDoRelationshipMap(relMapHeader);

  // Back always returns to the Delivery Orders list (owner 2026-07-24: every
  // details page's back button goes to its relevant list, not wherever
  // browser history happens to point). The list restores its own sticky
  // filters, so the prior filtered view comes back — no context lost.
  const goBack = () => navigate(scmListReturnTo("/scm/delivery-orders"));
  const goEdit = () => id && navigate(`/scm/delivery-orders/new?edit=${id}`);
  /* Asks WHY before it cancels (owner 2026-09-14) — the prompt is the
     confirmation, and the server refuses a cancel without the reason. */
  const doCancel = () => {
    if (deliveryOrder) void cancelDo(deliveryOrder.id, deliveryOrder.do_number);
  };
  const doStatusUpper = (deliveryOrder?.status || "").toUpperCase();
  const courierLock = doCourierLockReason(deliveryOrder);
  const byCourier = postageStatusReason(deliveryOrder);
  const cancelBlocked = postageCancelReason(deliveryOrder);
  const revertPlan: { to: "DISPATCHED" | "LOADED" | "DRAFT"; label: string; body: string } | null =
    doHasArrived(doStatusUpper)
      ? { to: "DISPATCHED", label: "Undo delivered", body: "Moves the delivery order back to Loaded (on the lorry). No stock moves. The proof-of-delivery photos and signature stay on the order. A Problem the driver pressed that was counted as delivered goes back to Operation to decide. Refused while an invoice or a delivery return is on it, or while an issue reported after delivery is not handled." }
      : doStatusUpper === "LOADED"
      ? { to: "DRAFT", label: "Undo load", body: "Returns the goods to warehouse stock and moves the delivery order back to Draft." }
      : doStatusUpper === "DISPATCHED"
        ? { to: "LOADED", label: "Undo dispatch", body: "Moves the delivery order back to Loaded. The goods stay out of stock — undo the load next to return them." }
        : null;
  const doRevert = async () => {
    if (!deliveryOrder || !revertPlan) return;
    const reason = await askPrompt({
      title: `${revertPlan.label} — ${deliveryOrder.do_number}?`,
      body: revertPlan.body,
      placeholder: "Reason (e.g. scanned the wrong order)",
      confirmLabel: revertPlan.label,
      multiline: true,
      validate: (v) => (v.trim() ? null : "A reason is required."),
    });
    if (reason == null) return;
    revert.mutate({ id: deliveryOrder.id, toStatus: revertPlan.to, reason: reason.trim() });
  };
  /* The ONE status-advance control. Its verb and its target both come from
     do-next-step.ts, so a DRAFT delivery order gets the same "Confirm"
     (→ DISPATCHED) the mobile shell has always offered — until now the desktop
     had no way to advance a draft at all: `canMarkSigned` excluded DRAFT and no
     other control on this page or its editor writes a status. A draft raised on
     the desktop could only be moved forward by picking up a phone, which is
     precisely the "我又不是两套系统" complaint in a second costume. Same
     endpoint, same body, same permission gate the phone already uses. */
  const doAdvance = () => {
    if (!deliveryOrder) return;
    const step = doAdvanceStep(deliveryOrder.status);
    if (!step) return;
    /* The only advance step now is DRAFT → Confirm (owner 2026-08-21 removed
       "Mark signed"); closing a delivery with its signature is the driver's
       Proof-of-Delivery screen. So there is nothing to warn about here. */
    updateStatus.mutate({ id: deliveryOrder.id, status: step.status });
  };
  const goConvertToSi = () =>
    deliveryOrder && navigate(convertToLink('doToSi', deliveryOrder.id));

  const doDeliverPdf = (action: PdfAction) => {
    if (!deliveryOrder) return Promise.resolve();
    const salesperson =
      deliveryOrder.salesperson_name ||
      salespersonNameOf(deliveryOrder.agent, deliveryOrder.salesperson_id, "") ||
      null;
    return import("../../vendor/scm/lib/delivery-order-pdf")
      .then(async ({ generateDeliveryOrderPdf }) => {
        const { armDoScanToken } = await import("../../vendor/scm/lib/do-scan-token-arm");
        const header = await armDoScanToken(
          deliveryOrder as Record<string, unknown>,
          (deliveryOrder as { id?: string }).id ?? "",
        );
        return generateDeliveryOrderPdf({ ...header, salesperson } as never, items as never, { action });
      })
      .then(() => {
        if (action !== "preview") closeModal();
      })
      .catch((e) =>
        notify({
          title: "PDF generation failed",
          body: e instanceof Error ? e.message : "Something went wrong.",
          tone: "error",
        })
      );
  };

  const printRows: PrintPreviewRow[] = deliveryOrder
    ? [
        { label: "Deliver to", value: deliveryOrder.debtor_name },
        { value: shipTo(deliveryOrder).join(", ") || "No address on file" },
        {
          label: "Driver",
          value:
            (deliveryOrder.driver_name || "Unassigned") +
            (deliveryOrder.vehicle ? ` · ${deliveryOrder.vehicle}` : ""),
        },
        {
          label: "DO date",
          value:
            fmtDate(deliveryOrder.do_date) +
            (deliveryOrder.customer_delivery_date
              ? ` · Scheduled ${fmtDate(deliveryOrder.customer_delivery_date)}`
              : ""),
        },
        {
          label: "Items",
          value: `${items.length} line${items.length === 1 ? "" : "s"} · ${items.reduce(
            (sum, l) => sum + Number(l.qty ?? 0),
            0
          )} unit${items.reduce((sum, l) => sum + Number(l.qty ?? 0), 0) === 1 ? "" : "s"}`,
        },
      ]
    : [];

  const lineColumns: Column<DoItem>[] = [
    {
      key: "item",
      label: "Item",
      alwaysVisible: true,
      getValue: (l) => l.item_code,
      /* Item CODE first, then the variant subtitle; description dropped (owner 2026-07-24) — the shared order-line rule
         (vendor/shared/line-identity.ts). Converged onto the helper from this
         page's own #647 copy: same behaviour, one source. The code still BINDS
         via getValue above. */
      render: (l) => {
        const { primary, secondary } = orderLineIdentity({
          code: l.item_code,
          description: l.description,
          variant: buildVariantSummary(l.item_group ?? "others", l.variants) || (l.description2 ?? ""),
        });
        return (
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-ink">
              {primary}
            </div>
            {secondary && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-ink-muted">
                <span className="truncate text-ink-secondary">
                  {secondary}
                </span>
              </div>
            )}
            {doLineScreenText(l) && (
              <div className="mt-1 whitespace-pre-wrap break-words text-[11px] text-ink-secondary">
                {doLineScreenText(l)}
              </div>
            )}
            {l.ac_substituted && (
              <div className="mt-1">
                <Badge tone="warning" size="xs">
                  Substituted at dispatch — not on the SO
                </Badge>
              </div>
            )}
            {l.committed_po_batch_no && (
              <div className="mt-1">
                <CommittedBatchCell poNo={l.committed_po_batch_no} />
              </div>
            )}
            {((l.source_pos?.length ?? 0) > 0 || (l.source_chains?.length ?? 0) > 0) && (
              <div className="mt-1 flex min-w-0 flex-wrap items-start gap-1.5">
                <span className="pt-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                  Source
                </span>
                <SourceChainChips pos={l.source_pos ?? []} chains={l.source_chains} />
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: "type",
      label: "Type",
      width: "88px",
      getValue: (l) => (isFocLine(l) ? "FOC" : "Sale"),
      render: (l) => {
        const isFoc = isFocLine(l);
        return (
          <Badge tone={isFoc ? "warning" : "neutral"} size="xs">
            {isFoc ? "FOC" : "Sale"}
          </Badge>
        );
      },
    },
    {
      key: "qty",
      label: "Qty to deliver",
      width: "132px",
      align: "right",
      getValue: (l) => l.qty,
      render: (l) => (
        <span className="font-money text-[14px] font-semibold text-ink">
          {fmtQty(l.qty)}
          <span className="ml-1 text-[10.5px] font-normal text-ink-muted">
            {l.uom || ""}
          </span>
        </span>
      ),
    },
    /* Delivery date, per line. The API has returned `line_delivery_date` on
       every detail GET since the column went in (the ITEM select above), and
       this page simply never rendered it — so the date an operator could see
       and edit in the DO form was invisible on the document itself. Owner
       2026-09-11: 「我看到是有的 可是外面没有」.

       getValue is the ISO string so the column sorts, filters and exports as a
       date; `render` formats it. An inherited date (the header's, not typed on
       this line) is shown muted, the same distinction the form's date field
       makes with its "Auto-inherited" styling. */
    {
      key: "lineDeliveryDate",
      label: "Delivery date",
      width: "132px",
      getValue: (l) => l.line_delivery_date ?? "",
      render: (l) =>
        l.line_delivery_date ? (
          <span
            className={
              l.line_delivery_date_overridden
                ? "text-[13px] text-ink"
                : "text-[13px] text-ink-secondary"
            }
            title={
              l.line_delivery_date_overridden
                ? "Set on this line"
                : "Follows the header's customer delivery date"
            }
          >
            {fmtDate(l.line_delivery_date)}
          </span>
        ) : (
          <span className="text-[13px] text-ink-muted">—</span>
        ),
    },
    {
      key: "photos",
      label: "Photos",
      width: "110px",
      getValue: (l) => (l.photo_urls ?? []).length,
      render: (l) => (
        <DoLinePhotoStrip
          doId={id ?? ""}
          itemId={l.id}
          photoKeys={l.photo_urls ?? []}
        />
      ),
    },
  ];

  if (!id) {
    return (
      <div className="p-8 text-center text-ink-muted">
        No delivery order specified.
      </div>
    );
  }
  if (detail.isPending) {
    return (
      <div className="animate-fade-in p-8 text-center text-ink-muted">
        <DoDetailWarmup id={id} />
        Loading delivery order…
      </div>
    );
  }
  if (detail.error || !deliveryOrder) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <div className="mb-2 font-display text-[18px] font-extrabold text-err">
          Couldn't load delivery order
        </div>
        <p className="text-[13px] text-ink-muted">
          {(detail.error as Error | undefined)?.message ??
            "The delivery order was not found."}
        </p>
        <div className="mt-4">
          <Button variant="secondary" onClick={goBack} icon={<ArrowLeft size={14} />}>
            Back to Delivery Orders
          </Button>
        </div>
      </div>
    );
  }

  const goCall = () => {
    if (!deliveryOrder?.phone) return;
    window.location.href = `tel:${deliveryOrder.phone.replace(/\s+/g, "")}`;
  };

  const rawStatus = (deliveryOrder.status || "").toLowerCase();
  const advanceStep = doAdvanceStep(deliveryOrder.status);
  const advanceReason = byCourier ?? doAdvanceBlockReason(deliveryOrder.status);
  const siReason = siTransferBlockReason(deliveryOrder.status);
  const canConvertToSi = siReason === null;
  const isCancelled = rawStatus === "cancelled";

  const soNo = deliveryOrder.so_doc_no;

  return (
    <div className="pb-56 md:pb-0">
      <div className="sticky top-0 z-20 -mx-4 -mt-4 bg-sidebar text-sidebar-ink shadow-slab md:hidden">
        <div className="flex items-center justify-between gap-3 px-4 pt-3">
          <button
            type="button"
            onClick={goBack}
            className="inline-flex items-center gap-1 text-[14px] font-semibold text-accent-bright"
            aria-label="Back to Delivery Orders"
          >
            <ArrowLeft size={16} /> DOs
          </button>
          <span className="font-mono text-[12.5px] font-semibold text-sidebar-ink">
            {deliveryOrder.do_number}
          </span>
          <button
            type="button"
            className="text-sidebar-ink-muted"
            aria-label="More actions"
          >
            <MoreHorizontal size={18} />
          </button>
        </div>
        <div className="px-4 pb-4 pt-3">
          <h1 className="font-display text-[19px] font-bold leading-tight text-white">
            {deliveryOrder.debtor_name || "—"}
          </h1>
          <div className="mt-2">
            <span className="inline-flex items-center gap-1.5">
              <Badge tone={badgeTone} variant="solid" size="xs">
                {stageLabel}
              </Badge>
              <HoldChip onHold={deliveryOrder.on_hold} reason={deliveryOrder.hold_reason} />
            </span>
          </div>
        </div>
      </div>

      <div className="sticky top-0 z-10 -mx-4 hidden border-b border-border bg-bg/95 px-4 py-4 backdrop-blur-sm sm:-mx-6 sm:px-6 md:block">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <button
              type="button"
              onClick={goBack}
              aria-label="Back to Delivery Orders"
              className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-ink-secondary hover:border-primary/50 hover:text-primary"
            >
              <ArrowLeft size={16} />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="font-display text-[22px] font-extrabold leading-tight tracking-tight text-ink">
                  {deliveryOrder.debtor_name || "—"}
                </h1>
                <span className="inline-flex items-center gap-1.5">
                  <Badge tone={badgeTone} size="sm">
                    {stageLabel}
                  </Badge>
                  <HoldChip onHold={deliveryOrder.on_hold} reason={deliveryOrder.hold_reason} />
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-secondary">
                <span className="font-mono font-semibold text-accent-ink">
                  {deliveryOrder.do_number}
                </span>
                <Divider />
                <span>DO date {fmtDate(deliveryOrder.do_date)}</span>
                <Divider />
                <span>
                  {items.length} line{items.length === 1 ? "" : "s"}
                </span>
                {soNo && (
                  <>
                    <Divider />
                    <span className="inline-flex items-center gap-1">
                      ⇄ from{" "}
                      <span className="font-mono font-semibold text-ink-secondary">
                        {soNo}
                      </span>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-shrink-0 flex-col items-end gap-1.5">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="ghost"
              icon={<History size={14} />}
              onClick={() => setHistoryOpen(true)}
            >
              History
            </Button>
            <Button
              variant="ghost"
              icon={<Share2 size={14} />}
              onClick={() => setModal("relmap")}
            >
              Relationship Map
            </Button>
            <Button
              variant="secondary"
              icon={<Printer size={14} />}
              onClick={() => setModal("print")}
            >
              Print PDF
            </Button>
            {!isCancelled && canWriteDo && (
              <Button
                variant="danger"
                icon={<XCircle size={14} />}
                onClick={doCancel}
                disabled={cancelPending || cancelBlocked !== null}
                title={cancelBlocked ?? undefined}
                aria-describedby={courierLock ? "do-courier-reason" : cancelBlocked ? "do-advance-reason" : undefined}
              >
                Cancel DO
              </Button>
            )}
            {canRevertDelivery(user) && revertPlan && (
              <Button
                variant="secondary"
                icon={<Undo2 size={14} />}
                onClick={doRevert}
                disabled={revert.isPending || byCourier !== null}
                title={byCourier ?? undefined}
                aria-describedby={byCourier ? "do-advance-reason" : undefined}
              >
                {revertPlan.label}
              </Button>
            )}
            {/* ── The two status-driven controls. BOTH ARE ALWAYS RENDERED for
                anyone who may operate a DO — disabled when the state forbids
                them, never removed, and each carrying the sentence that says
                why and what to do instead.

                Owner, 2026-08-18, holding one delivery order from each company
                side by side: "一个公司显示 Transfer to Sales Invoice，另一个公司
                却是 Mark signed，这不是同一个系统会统一的东西来的吗？我又不是两套
                系统." The code was correct — the two documents differed only in
                STATUS — but the transfer was not shown as unavailable, it was
                not shown at all, so from the second seat the product simply did
                not have the feature. Absence is not a message.

                The ADVANCE slot keeps one job (move THIS document along) and the
                TRANSFER slot keeps one job (produce the NEXT document), so the
                green button in this corner never changes meaning between two
                documents. That is the other half of the complaint: the operator
                should not have to read a status badge to learn what the primary
                button will do. ── */}
            {canWriteDo && advanceStep && (
              <Button
                variant="secondary"
                icon={<CheckCircle2 size={14} />}
                onClick={doAdvance}
                disabled={byCourier !== null}
                title={byCourier ?? undefined}
                aria-describedby={byCourier ? "do-advance-reason" : undefined}
              >
                {advanceStep.label}
              </Button>
            )}
            {/* The transfer takes the PRIMARY slot; the advance above stays
                secondary because it changes THIS document's own status rather
                than producing the next document (owner rule, 2026-08-17). */}
            {canWriteDo && (
              <Button
                variant="primary"
                icon={<Receipt size={14} />}
                onClick={goConvertToSi}
                disabled={!canConvertToSi}
                title={siReason ?? undefined}
                aria-describedby={siReason ? "do-si-reason" : undefined}
              >
                {transferToLabel('si')}
              </Button>
            )}
            {canWriteDo && (
              <Button
                variant="primary"
                icon={<Edit3 size={14} />}
                onClick={goEdit}
              >
                Edit
              </Button>
            )}
          </div>
          {(canWriteDo || (byCourier && canRevertDelivery(user))) && (
            <div className="flex max-w-[420px] flex-col items-end gap-0.5 text-right">
              <NextStepNote id="do-advance-reason" reason={advanceReason} />
              <NextStepNote id="do-si-reason" reason={siReason} />
              <NextStepNote id="do-courier-reason" reason={isCancelled ? null : courierLock} />
            </div>
          )}
          </div>
        </div>
      </div>

      <div className="py-5">
        <div className="mb-3 rounded-lg border border-border bg-surface p-4 shadow-stone md:hidden">
          <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
            Delivery status
          </div>
          <div className="mt-1 font-display text-[22px] font-bold leading-tight text-ink">
            {EFFECTIVE_TONE[effectiveOf(deliveryOrder)].label}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
            <span>
              {deliveryOrder.customer_delivery_date
                ? `Scheduled ${fmtDate(deliveryOrder.customer_delivery_date)}`
                : deliveryOrder.expected_delivery_at
                  ? `Expected ${fmtDate(deliveryOrder.expected_delivery_at)}`
                  : "Not scheduled"}
            </span>
            <span>· {totalQty} items</span>
            {shipFromLabel && (
              <span>· {shipFromLabel}</span>
            )}
          </div>
        </div>

        <DetailGrid>
          <DetailMain>
            <Section title="Customer info">
              <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-3">
                <Field
                  label="Customer SO No."
                  value={soOf(deliveryOrder)}
                  mono={soOf(deliveryOrder) !== "—"}
                  accent={soOf(deliveryOrder) !== "—"}
                  muted={soOf(deliveryOrder) === "—"}
                />
                <Field
                  label="Customer name"
                  value={deliveryOrder.debtor_name || "—"}
                />
                <Field
                  label="Ref No."
                  value={refOf(deliveryOrder)}
                  mono={refOf(deliveryOrder) !== "—"}
                  accent={refOf(deliveryOrder) !== "—"}
                  muted={refOf(deliveryOrder) === "—"}
                />
                <Field
                  label="Phone"
                  value={formatPhone(deliveryOrder.phone) || "Not provided"}
                  muted={!deliveryOrder.phone}
                  mono={!!deliveryOrder.phone}
                />
                <Field
                  label="Email"
                  value={deliveryOrder.email || "Not provided"}
                  muted={!deliveryOrder.email}
                />
                <Field
                  label="Customer type"
                  value={deliveryOrder.customer_type || "—"}
                  muted={!deliveryOrder.customer_type}
                />
                <Field
                  label="Salesperson"
                  value={
                    deliveryOrder.salesperson_name ||
                    salespersonNameOf(
                      deliveryOrder.agent,
                      deliveryOrder.salesperson_id,
                      "Unassigned"
                    )
                  }
                  muted={
                    !deliveryOrder.agent &&
                    !deliveryOrder.salesperson_name &&
                    !deliveryOrder.salesperson_id
                  }
                />
                <Field
                  label="Branding"
                  value={brandOf(deliveryOrder)}
                  muted={brandOf(deliveryOrder) === "—"}
                />
                <Field
                  label="Building / venue"
                  value={
                    [deliveryOrder.building_type, deliveryOrder.venue]
                      .filter(Boolean)
                      .join(" · ") || "—"
                  }
                  muted={!deliveryOrder.building_type && !deliveryOrder.venue}
                />
              </div>
            </Section>

            <Section title="Delivery address">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-[1.4fr_1fr] sm:divide-x sm:divide-border-subtle">
                <div className="sm:pr-6">
                  <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                    Ship to
                  </div>
                  <div className="mt-1.5 text-[14px] font-semibold leading-relaxed text-ink">
                    {shipTo(deliveryOrder).length > 0 ? (
                      shipTo(deliveryOrder).map((line, i) => (
                        <div key={i}>{line}</div>
                      ))
                    ) : (
                      <span className="text-ink-muted">Not provided</span>
                    )}
                  </div>
                  {deliveryOrder.sales_location && (
                    <div className="mt-3 inline-flex items-center gap-2 rounded-md bg-primary-soft px-2.5 py-1 text-[11.5px] font-semibold text-primary-ink">
                      <Warehouse size={12} />
                      {deliveryOrder.sales_location}
                    </div>
                  )}
                </div>
                <div className="sm:pl-6">
                  <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">
                    Emergency contact
                  </div>
                  <div className="mt-1.5 text-[12.5px] text-ink-muted">
                    Only if unreachable on delivery day
                  </div>
                  <div className="mt-2.5 text-[14px] font-semibold text-ink">
                    {deliveryOrder.emergency_contact_name ||
                      deliveryOrder.emergency_contact_phone ||
                      "Not provided"}
                  </div>
                  {deliveryOrder.emergency_contact_phone && (
                    <div className="mt-1 font-mono text-[12.5px] text-ink-secondary">
                      {formatPhone(deliveryOrder.emergency_contact_phone)}
                    </div>
                  )}
                  {deliveryOrder.emergency_contact_relationship && (
                    <div className="mt-1 text-[12px] text-ink-muted">
                      {deliveryOrder.emergency_contact_relationship}
                    </div>
                  )}
                </div>
              </div>
            </Section>

            <Section title="Delivery info">
              <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-3">
                <Field label="DO date" value={fmtDate(deliveryOrder.do_date)} />
                <Field
                  label="Expected delivery"
                  value={fmtDate(deliveryOrder.expected_delivery_at)}
                  muted={!deliveryOrder.expected_delivery_at}
                />
                <Field
                  label="Customer delivery date"
                  value={
                    deliveryOrder.customer_delivery_date
                      ? fmtDate(deliveryOrder.customer_delivery_date)
                      : "Not scheduled"
                  }
                  muted={!deliveryOrder.customer_delivery_date}
                />
                <Field
                  label={DELIVER_BEFORE_LABEL}
                  value={<DeliverBeforeText value={deliveryOrder.customer_deliver_by_date} late={isAfterDeliverBefore(deliveryOrder.customer_delivery_date ?? deliveryOrder.expected_delivery_at, deliveryOrder.customer_deliver_by_date)} className={null} toneClassName={null} />}
                  muted={!deliveryOrder.customer_deliver_by_date}
                />
                <Field
                  label="Ship-from warehouse"
                  value={shipFromLabel || "Not recorded"}
                  muted={
                    !deliveryOrder.warehouse_id && !deliveryOrder.sales_location
                  }
                />
              </div>

              <DriverSubCard header={deliveryOrder} />

              {foldedNote && (
                <div className="mt-4 rounded-lg border border-warning-text/25 bg-warning-bg px-4 py-3">
                  <div className="font-mono text-[9.5px] font-semibold uppercase tracking-brand text-warning-text">
                    Note
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-warning-text">
                    {foldedNote}
                  </p>
                </div>
              )}
            </Section>

            <Section
              title={`Line items · ${items.length}`}
              actions={
                <span className="text-[11.5px] text-ink-muted">
                  Delivery quantities — no pricing
                </span>
              }
            >
              <DataTable<DoItem>
                tableId={`do-lines-${id}`}
                layoutFamily={DATA_TABLE_LAYOUT_FAMILIES.deliveryOrderLines} persistSort={false} persistFilters={false}
                rows={items}
                loading={false}
                columns={lineColumns}
                getRowKey={(l) => l.id}
                emptyLabel="No line items"
              />
            </Section>
          </DetailMain>

          <DetailAside>
            <div className="hidden lg:sticky lg:top-[124px] space-y-3 md:block">
              <DeliveryStatusCard header={deliveryOrder} totalQty={totalQty} shipFrom={shipFromLabel} />

              {/* Owner 2026-07-17: Totals·Margin (Revenue/Cost/Margin) card
                  removed from the DO document view for EVERYONE — costing moves
                  to the separate Finance "Fulfillment Costing" module. */}

              <SourceRackCard
                items={items}
                doId={deliveryOrder.id}
                locked={(DO_SHIPPED_STATES as readonly string[]).some((s) => s.toLowerCase() === rawStatus)}
                notify={notify}
              />

              <AsideCard title="Key dates">
                <KeyDateRow k="DO date" v={fmtDate(deliveryOrder.do_date)} />
                <KeyDateRow
                  k="Scheduled"
                  v={
                    deliveryOrder.customer_delivery_date
                      ? fmtDate(deliveryOrder.customer_delivery_date)
                      : deliveryOrder.expected_delivery_at
                        ? fmtDate(deliveryOrder.expected_delivery_at)
                        : "Not set"
                  }
                  muted={
                    !deliveryOrder.customer_delivery_date &&
                    !deliveryOrder.expected_delivery_at
                  }
                />
                <KeyDateRow
                  k={DELIVER_BEFORE_LABEL}
                  v={<DeliverBeforeText value={deliveryOrder.customer_deliver_by_date} late={isAfterDeliverBefore(deliveryOrder.customer_delivery_date ?? deliveryOrder.expected_delivery_at, deliveryOrder.customer_deliver_by_date)} className={null} toneClassName={null} />}
                  muted={!deliveryOrder.customer_deliver_by_date}
                />
                <KeyDateRow
                  k="Delivered"
                  v={doIsDelivered(deliveryOrder)
                    ? (deliveryOrder.delivered_at ? fmtDate(deliveryOrder.delivered_at) : "Delivered")
                    : effectiveOf(deliveryOrder) === "shipped" ? "Pending" : EFFECTIVE_TONE[effectiveOf(deliveryOrder)].label}
                  muted={!doIsDelivered(deliveryOrder) && (effectiveOf(deliveryOrder) === "shipped" || effectiveOf(deliveryOrder) === "draft")}
                />
              </AsideCard>

              <ConsignmentSourceCard kind="do" id={deliveryOrder.id} />
              <DoDeliveryIssuesCard doId={deliveryOrder.id} />
              <DoProofOfDeliveryCard h={deliveryOrder} />
              <DoEarlierPodAttempts doId={deliveryOrder.id} docNo={deliveryOrder.do_number || `DO ${deliveryOrder.id.slice(0, 8)}`} />

              <AsideCard title="People">
                <PersonRow
                  initials={
                    deliveryOrder.driver_name
                      ? initialsOf(deliveryOrder.driver_name)
                      : "?"
                  }
                  name={deliveryOrder.driver_name || "Driver"}
                  role={
                    deliveryOrder.driver_name
                      ? `Driver${deliveryOrder.vehicle ? ` · ${deliveryOrder.vehicle}` : ""}`
                      : "Not yet assigned"
                  }
                  tone={deliveryOrder.driver_name ? "accent" : "neutral"}
                />
                <PersonRow
                  initials={initialsOf(
                    deliveryOrder.issued_by_name ||
                      deliveryOrder.issued_by_name ||
                      deliveryOrder.salesperson_name ||
                      salespersonNameOf(
                        deliveryOrder.agent,
                        deliveryOrder.salesperson_id,
                        ""
                      )
                  )}
                  name={
                    deliveryOrder.issued_by_name ||
                    deliveryOrder.salesperson_name ||
                    salespersonNameOf(
                      deliveryOrder.agent,
                      deliveryOrder.salesperson_id,
                      "Issued by"
                    )
                  }
                  role={
                    deliveryOrder.issued_by_name
                      ? "Issued by"
                      : deliveryOrder.agent || deliveryOrder.salesperson_id
                        ? "Salesperson"
                        : "Not recorded"
                  }
                  tone="neutral"
                />
              </AsideCard>

              {deliveryOrder.so_doc_no && (
                <AsideCard title={`Collected on ${deliveryOrder.so_doc_no}`}>
                  <CollectedOnOrderCard
                    soDocNo={deliveryOrder.so_doc_no}
                    payments={soPaymentsQ.data}
                    error={soPaymentsQ.error}
                    isLoading={soPaymentsQ.isLoading}
                    currency={deliveryOrder.currency}
                  />
                </AsideCard>
              )}

              <AsideCard title="Recent activity">
                <ActivityRow
                  title={`Status · ${EFFECTIVE_TONE[effectiveOf(deliveryOrder)].label}`}
                  meta={fmtDate(deliveryOrder.do_date)}
                  dot={
                    EFFECTIVE_TONE[effectiveOf(deliveryOrder)].tone === "success"
                      ? "success"
                      : EFFECTIVE_TONE[effectiveOf(deliveryOrder)].tone === "error"
                        ? "muted"
                        : "primary"
                  }
                />
                {deliveryOrder.customer_delivery_date && (
                  <ActivityRow
                    title={`Delivery scheduled ${fmtDate(deliveryOrder.customer_delivery_date)}`}
                    meta={fmtDate(deliveryOrder.do_date)}
                    dot="primary"
                  />
                )}
                <ActivityRow
                  title={
                    deliveryOrder.so_doc_no
                      ? `Created from ${deliveryOrder.so_doc_no}`
                      : "Created"
                  }
                  meta={`${fmtDate(deliveryOrder.created_at || deliveryOrder.do_date)}${
                    deliveryOrder.issued_by_name
                      ? ` · ${deliveryOrder.issued_by_name}`
                      : ""
                  }`}
                  dot="muted"
                  isLast
                />
              </AsideCard>
            </div>
          </DetailAside>
        </DetailGrid>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface/95 px-3 pb-6 pt-2.5 shadow-slab backdrop-blur-sm md:hidden">
        {canWriteDo && (
          <div className="mb-1.5 flex flex-col gap-0.5">
            <NextStepNote id="do-advance-reason-phone" reason={advanceReason} />
            <NextStepNote id="do-si-reason-phone" reason={siReason} />
          </div>
        )}
        {canWriteDo && (
          <div className="mb-2 flex items-center gap-2">
            {advanceStep && (
            <button
              type="button"
              onClick={doAdvance}
              disabled={byCourier !== null}
              aria-describedby={byCourier ? "do-advance-reason-phone" : undefined}
              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-[13.5px] font-bold text-ink hover:bg-surface-dim disabled:opacity-40"
            >
              <CheckCircle2 size={16} /> {advanceStep.label}
            </button>
            )}
            <button
              type="button"
              onClick={goConvertToSi}
              disabled={!canConvertToSi}
              aria-describedby={siReason ? "do-si-reason-phone" : undefined}
              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary text-[13.5px] font-bold text-white shadow-sm hover:bg-primary-ink disabled:bg-primary/40"
            >
              <Receipt size={16} /> {transferToLabel('si')}
            </button>
          </div>
        )}
        <div className="flex items-center gap-2">
          {canWriteDo && (
            <button
              type="button"
              onClick={goEdit}
              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface text-[13.5px] font-bold text-ink hover:bg-surface-dim"
            >
              <Edit3 size={16} /> Edit
            </button>
          )}
          <button
            type="button"
            onClick={() => setModal("print")}
            className={cn(
              "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-surface-2 text-primary-ink hover:bg-primary-soft",
              canWriteDo ? "w-11" : "flex-1 text-[13.5px] font-bold"
            )}
            aria-label="Print PDF"
          >
            <Printer size={17} />
            {!canWriteDo && <span>Print PDF</span>}
          </button>
          <button
            type="button"
            onClick={goCall}
            disabled={!deliveryOrder.phone}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg bg-surface-2 text-primary-ink hover:bg-primary-soft disabled:opacity-40"
            aria-label={
              deliveryOrder.phone
                ? `Call ${deliveryOrder.phone}`
                : "No phone on file"
            }
          >
            <PhoneIcon size={17} />
          </button>
        </div>
      </div>

      {historyOpen && (
        <DocumentHistoryDrawer doc="DELIVERY_ORDER" id={String(deliveryOrder.id)}
          label={deliveryOrder.do_number} onClose={() => setHistoryOpen(false)} />
      )}
      <DocumentRelationshipMapModal
        open={modal === "relmap"}
        fullMap={id ? { type: "do", id: id } : null}
        onClose={closeModal}
        nodes={chainNodes}
        onNodeClick={(n) => {
          if (onChainNodeClick(n)) closeModal();
        }}
        pairing={chainPairing}
        stockPaths={chainStockPaths}
      />
      <DocumentChoiceDialog
        prompt={chainChoice}
        onClose={closeChainChoice}
        onPick={pickChainChoice}
      />
      <PrintPreviewModal
        open={modal === "print"}
        onClose={closeModal}
        docTitle="Delivery Order"
        docNo={deliveryOrder.do_number}
        rows={printRows}
        onViewPdf={() => doDeliverPdf("preview")}
        onPrint={() => doDeliverPdf("print")}
        onDownload={() => doDeliverPdf("save")}
      />
    </div>
  );
}

function Divider() {
  return (
    <span className="inline-flex items-center text-border-strong">
      <CircleDot size={4} className="mx-0.5 opacity-40" />
    </span>
  );
}

export default DeliveryOrderDetailV2;

/* HC-0002: the relationship map and the rack card start their reads with the
   header rather than after it (document flow began at ~0.8s on prod). Same
   hooks, same arguments as those panels; renders nothing. */
function DoDetailWarmup({ id }: { id: string | undefined }) {
  useDocumentFlow("do", id ?? null);
  useRacks();
  return null;
}
