import { useEffect, useRef, useState, useMemo, useCallback, type ReactNode } from "react";
import { NEXT_STAGE, STAGE_FUNNEL_DESC } from "./serviceCaseStages";
import { createPortal } from "react-dom";
import { useAnchoredPanel, anchoredPanelStyle } from "../lib/anchoredPanel";
import { Link, useSearchParams, useNavigate, useParams, Navigate } from "react-router-dom";
import {
  Plus,
  RefreshCw,
  Search,
  ChevronLeft,
  ChevronRight,
  ChevronsUp,
  ChevronUp,
  ChevronDown,
  Minus,
  Upload,
  MessageSquare,
  Truck as TruckIcon,
  Trash2,
  Pencil,
  Star,
  Package,
  UserPlus,
  Calendar,
  CalendarDays,
  List as ListIcon,
  LayoutGrid,
  ShieldCheck,
  AlertCircle,
  ClipboardCheck,
  User,
  Clock,
  DollarSign,
  Printer,
  Download,
  X,
  Check,
  ClipboardList,
  Wrench,
  Phone,
  MapPin,
  Play,
  Target,
  Image as ImageIcon,
  FileText,
} from "lucide-react";
import { HubGrid } from "../components/HubGrid";
import { PageHeader } from "../components/Layout";
import { KeptAnswersPanel } from "../components/keptAnswers/KeptAnswersPanel";
import { NumberInput } from "../vendor/scm/components/NumberInput";
import {
  DetailLayout,
  DetailGrid,
  DetailMain,
  DetailAside,
  HeaderButton,
} from "../components/DetailLayout";
import { Button } from "../components/Button";
import { DataTable, type Column } from "../components/DataTable";
import { STAGE_COLUMNS } from "./serviceCaseStageColumns";
import { UserMultiSelect, type UserOptionItem } from "../components/UserMultiSelect";
import { usePeopleNames } from "../hooks/peopleReads";
import {
  StatusDot,
  stageVariant,
  stageLabel,
  priorityColor,
  resolutionLabel,
} from "../components/StatusDot";
import { EmptyState } from "../components/EmptyState";
import { Badge } from "../components/Badge";
import { Panel, PanelSection, FieldRow } from "../components/Panel";
import { CaseAccessSection } from "../components/CaseAccessSection";
import { StopPortalLink } from "../components/assr/StopPortalLink";
import { SupplierReturnsList } from "../components/assr/SupplierReturnsList";
import { ReopenCaseControl } from "../components/assr/ReopenCaseControl";
import { CaseTimeline } from "../components/assr/CaseTimeline";
import { InlineEdit } from "../components/InlineEdit";
import { LoadFailed } from "../components/LoadFailed";
import { CasePhoneEdit } from "../components/assr/CasePhoneEdit";
import { PickupTrackingFields } from "../components/assr/PickupTrackingFields";
import { CaseSection } from "../components/assr/CaseSection";
import { ItemReadyFields } from "../components/assr/ItemReadyFields";
import { QcStageChipView } from "../components/assr/QcStageChipView";
import { GalleryUploadTile } from "../components/assr/GalleryUploadTile";
import { itemReadySummary, returnDoAttachmentCategory } from "../vendor/scm/lib/assr/item-ready";
import { VerificationFindingsFields } from "../components/assr/VerificationFindingsFields";
import { InspectByToggle } from "../components/assr/InspectByToggle";
import { VerificationOutcomeChips } from "../components/assr/VerificationOutcomeChips";
import { DeliveryByCard } from "./ServiceCaseDeliveryBy";
import { ExpandableText } from "../components/ExpandableText";
import { StatCard } from "../components/StatCard";
import { useQuery } from "../hooks/useQuery";
import { useSearchResultTransition } from "../hooks/useServerSearch";
import { useToast } from "../hooks/useToast";
import { useDialog } from "../hooks/useDialog";
import {
  booleanPreference,
  enumPreference,
  pageSizePreference,
  useIdentityPreference,
} from "../hooks/useIdentityPreference";
import { readAssrListFilter, writeAssrListFilter } from "../lib/assrListFilter";
import { useToday } from "../hooks/useToday";

const LOOKUP_CACHE = { staleTime: 300_000 } as const;

const SO_SUGGEST_MAX_H = 288;
import { useFocusFromUrl } from "../hooks/useFocusFromUrl";
import { useAuth } from "../auth/AuthContext";
import { isSalesStaff } from "../auth/salesAccess";
import { api, buildQuery } from "../api/client";
import { formatPhone } from "../../../shared/src/vendor/shared/phone";
import { uploadAssrAttachment } from "../lib/assrAttachmentUpload";
import { isPdfAttachment, openAssrAttachment } from "../lib/assrAttachmentOpen";
import {
  UploadDropZone,
  clipboardFiles,
  acceptedUploadFiles,
  hoveredUploadZones,
  useStrayFileDropGuard,
} from "../lib/uploadDropZone";
import { loadThumbFirst } from "../lib/imagePipeline";
import { formatCurrency, formatDate, formatDateTime, cn } from "../lib/utils";
import { ServiceMetrics } from "./ServiceMetrics";
import { ServiceSettingsView } from "./ServiceSettings";
import { ServiceLeadTimePortal } from "./ServiceLeadTimePortal";
import { Forbidden } from "./Forbidden";
import { PrintPreviewModal, usePrintPreview } from "../components/scm-v2/PrintPreviewModal";
import { PodPhotoAlbum } from "../components/scm-v2/PodPhotoAlbum";
import { reportPhotoPaths, useServiceCaseDraft, type ServiceCaseDraft } from "../vendor/scm/lib/delivery-issue-queries";
import { returnToWorkspaceOpener, useWorkspaceOpener } from "../lib/useWorkspaceOpener";
import { defaultBrandingForCompany, HOUZS_COMPANY_CODE } from "../lib/branding";
import { resolutionRoute, isStageActive, assrSubStatus, assrSubStatusAddsInfo, assrSubStatusLabel, ASSR_STAGES, ASSR_SUB_STATUSES } from "../vendor/scm/lib/assr/stages";
import { ASSR_ISSUE_CATEGORIES, ASSR_NOTE_AUDIENCES, assrNoteIsCustomerVisible, assrMergedPoText, missingCaseFields, type AssrNoteAudience } from "../vendor/scm/lib/assr/case-fields";
import { AssrOrderPoLine } from "../components/AssrOrderPoLine";
import { AssrExchangePoPanel } from "../components/AssrExchangePoPanel";
import { ASSR_STAGE_LABEL } from "../vendor/scm/lib/assr-stage-labels";
import { ANOTHER_RETURN_HINT } from "../vendor/scm/lib/assr/returns";
import type {
  Paginated,
  AssrCase,
  AssrDetail,
  AssrAttachment,
  AssrStage,
  PurchaseOrder,
} from "../types";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { CaseDocChips } from "../components/assr/CaseDocChips";
import { CaseDeliveryInfo } from "../components/assr/CaseDeliveryInfo";
import { DateField } from "../vendor/scm/components/DateField";
import {
  ASSR_PRODUCT_CATEGORIES_ENDPOINT,
  categoryChipList,
  splitCategories,
  toggleCategory,
} from "../lib/assrProductCategories";
import { FormTouchScope, useFormGuard } from "../hooks/useLeaveGuard";
import { CaseAddressFields, CASE_ADDRESS_DESKTOP } from "../components/assr/CaseAddressFields";
import { formatCaseAddress } from "../vendor/scm/lib/assr-case-address";
import { printFrameAs } from "../lib/printFrame";

type StageFilter = "ALL" | AssrStage;

const STAGE_OPTIONS: { value: StageFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "pending_review", label: "Review" },
  { value: "pending_solution", label: "Solution" },
  { value: "under_verification", label: "Verification" },
  { value: "pending_supplier_pickup", label: "Pickup / Return" },
  { value: "pending_item_ready", label: "Pending Item Ready" },
  { value: "pending_delivery_service", label: "Delivery / Service" },
  { value: "completed", label: "Completed" },
  { value: "voided", label: ASSR_STAGE_LABEL.voided },
];

const RESOLUTION_OPTIONS = [
  "replace_unit",
  "supplier_repair",
  "field_service_own",
  "field_service_supplier",
  "return_visit",
] as const;

const PRIORITY_OPTIONS = ["low", "normal", "high", "urgent"] as const;

const NCR_OPTIONS = [
  "material_defect",
  "workmanship",
  "transit_damage",
  "design",
  "installation",
  "customer_misuse",
  "other",
] as const;


type CaseViewMode = "list" | "board" | "calendar";

type CaseFilters = {
  stage?: string;
  search?: string;
  archived_only?: number;
  exclude_stage?: string;
  assigned_to?: number;
  creditor_code?: string;
};

const STAGE_LABEL_BY_VALUE: Record<string, string> = Object.fromEntries(
  STAGE_OPTIONS.filter((o) => o.value !== "ALL").map((o) => [o.value, o.label])
);

function caseStageLabel(stage: string): string {
  return STAGE_LABEL_BY_VALUE[stage] ?? stageLabel(stage);
}

type Urgency = "overdue" | "today" | "soon" | "later" | "none";

const URGENCY_ORDER: Urgency[] = ["overdue", "today", "soon", "later", "none"];

const URGENCY_META: Record<
  Urgency,
  { label: string; hint: string; hex: string; tint: string; text: string }
> = {
  overdue: { label: "Overdue",   hint: "Past SLA deadline",       hex: "#b23b3b", tint: "rgba(178,59,59,0.12)",  text: "#8f2f2f" },
  today:   { label: "Due today", hint: "SLA deadline within 24h", hex: "#c2740f", tint: "rgba(194,116,15,0.13)", text: "#8a540b" },
  soon:    { label: "Due soon",  hint: "SLA deadline in 1–3 days", hex: "#a16a2e", tint: "rgba(161,106,46,0.12)", text: "#7c5224" },
  later:   { label: "On track",  hint: "More than 3 days of SLA", hex: "#3f6b53", tint: "rgba(63,107,83,0.12)",  text: "#2f5340" },
  none:    { label: "No SLA",    hint: "No SLA deadline set",     hex: "#6c7167", tint: "rgba(108,113,103,0.10)", text: "#585d53" },
};

function caseUrgency(c: AssrCase): Urgency {
  if (c.stage === "completed") return "later";
  const h = c.hours_to_deadline;
  if (c.deadline_at == null || h == null) return "none";
  if (h < 0) return "overdue";
  if (h < 24) return "today";
  if (h < 72) return "soon";
  return "later";
}

function formatCountdown(h: number | null | undefined): string | null {
  if (h == null) return null;
  const abs = Math.abs(h);
  const txt = abs >= 48 ? `${Math.floor(abs / 24)}d` : `${Math.max(1, Math.round(abs))}h`;
  return h < 0 ? `${txt} overdue` : `${txt} left`;
}

function isoLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function fetchAllCases(filters: CaseFilters, signal: AbortSignal | undefined): Promise<Paginated<AssrCase>> {
  const per = 200;
  const first = await api.get<Paginated<AssrCase>>(`/api/assr${buildQuery({ ...filters, page: 1, per_page: per })}`, { signal });
  // HC-0002: the rest go out together once page 1 says how many there are;
  // walked one by one, five pages cost ~1.7s on prod.
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, Math.ceil(first.total / per) - 1) }, (_, i) =>
      api.get<Paginated<AssrCase>>(`/api/assr${buildQuery({ ...filters, page: i + 2, per_page: per })}`, { signal }),
    ),
  );
  const rows = [...first.data, ...rest.flatMap((p) => p.data)];
  return { ...first, data: rows, page: 1, per_page: rows.length };
}


type ServiceView = "hub" | "cases" | "metrics" | "lead_time" | "settings";

const SERVICE_VIEWS: ServiceView[] = [
  "hub",
  "cases",
  "metrics",
  "lead_time",
  "settings",
];

const SERVICE_ADMIN_VIEWS: ServiceView[] = ["settings", "lead_time"];

const VIEW_HEADER: Record<
  Exclude<ServiceView, "settings">,
  { title: string; about: string | null }
> = {
  hub: {
    title: "Service",
    about: null,
  },
  cases: {
    title: "Service Cases",
    about: null,
  },
  metrics: {
    title: "Quality Overview",
    about: null,
  },
  lead_time: {
    title: "Lead Time Portal",
    about: "How long a case may stay at each stage. Switch between Normal, Peak and Custom, and say why when you change it.",
  },
};

const SERVICE_ADMIN_DENIED = (
  <Forbidden reason="Service Maintenance is limited to people who can manage service cases. Ask an administrator if you need access." />
);

export function ServiceCases() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { can } = useAuth();
  const canManageService = can("service_cases.manage");
  const [storedView, setStoredView] = useIdentityPreference<ServiceView>(
    "assr:view",
    "cases",
    enumPreference(SERVICE_VIEWS),
  );
  const urlView = params.get("view") as ServiceView | null;
  const storedFallback: ServiceView =
    SERVICE_ADMIN_VIEWS.includes(storedView) && !canManageService
      ? "cases"
      : storedView;
  const view: ServiceView =
    urlView && SERVICE_VIEWS.includes(urlView) ? urlView : storedFallback;

  useEffect(() => {
    if (view !== storedView) setStoredView(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  useEffect(() => {
    if (urlView === "lead_time") {
      navigate("/assr?view=settings&tab=lead_time", { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlView]);

  const [showCreate, setShowCreate] = useState(params.get("new") === "1");

  return (
    <div>
      {view !== "settings" && (
        <PageHeader
          eyebrow="Operations · Service"
          title={VIEW_HEADER[view].title}
          info={VIEW_HEADER[view].about ?? undefined}
          primaryAction={
            view === "cases" ? (
              <Button
                variant="primary"
                icon={<Plus size={14} />}
                onClick={() => setShowCreate(true)}
              >
                New Case
              </Button>
            ) : undefined
          }
        />
      )}

      {view === "hub" && (
        <HubGrid
          cards={[
            { key: "cases", label: "Service Cases", description: "Every complaint, from the first report to the customer's goods put right.", icon: ClipboardList, onClick: () => navigate("/assr?view=cases") },
            { key: "metrics", label: "Quality Overview", description: "How many cases are open, how long they take, and whose goods come back.", icon: ShieldCheck, onClick: () => navigate("/assr?view=metrics") },
            ...(canManageService
              ? [{ key: "settings", label: "Service Maintenance", description: "The lists people choose from, and how long each stage may take.", icon: Wrench, onClick: () => navigate("/assr?view=settings") }]
              : []),
          ]}
        />
      )}

      {view === "cases" && (
        <>
          {can("service_cases.write") && <KeptAnswersPanel kind="cases" className="mb-3" />}
          <CasesView showCreate={showCreate} setShowCreate={setShowCreate} />
        </>
      )}
      {view === "metrics" && <ServiceMetrics />}
      {view === "lead_time" &&
        (canManageService ? <ServiceLeadTimePortal /> : SERVICE_ADMIN_DENIED)}
      {view === "settings" &&
        (canManageService ? <ServiceSettingsView /> : SERVICE_ADMIN_DENIED)}
    </div>
  );
}

function CasesView({
  showCreate,
  setShowCreate,
}: {
  showCreate: boolean;
  setShowCreate: (v: boolean) => void;
}) {
  const toast = useToast();
  const dialog = useDialog();
  const navigate = useNavigate();
  const { user } = useAuth();
  // Search + stage restore from a per-tab session record, so opening a case and
  // clicking Back returns to the still-filtered list (owner 2026-07-24, session
  // scope — see lib/assrListFilter.ts). The other list filters already persist
  // via useIdentityPreference; these two were the reset-on-unmount gap.
  const [stage, setStage] = useState<StageFilter>(
    () => (readAssrListFilter().stage as StageFilter) || "ALL",
  );
  const [search, setSearch] = useState(() => readAssrListFilter().search);
  useEffect(() => {
    writeAssrListFilter({ search, stage });
  }, [search, stage]);
  const [showArchived, setShowArchived] = useIdentityPreference("assr:showArchived", false, booleanPreference);
  const [myCases, setMyCases] = useIdentityPreference("assr:myCases", false, booleanPreference);
  const [hideCompleted, setHideCompleted] = useIdentityPreference("assr:hideCompleted", false, booleanPreference);
  const [bulkSelected, setBulkSelected] = useState<Set<number>>(new Set());
  const [params, setParams] = useSearchParams();
  const creditorFilter = params.get("creditor_code");

  const caseViewParam = params.get("cases");
  const caseView: CaseViewMode =
    caseViewParam === "board" || caseViewParam === "calendar"
      ? caseViewParam
      : "list";
  const setCaseView = (next: CaseViewMode) => {
    const nextParams = new URLSearchParams(params);
    if (next === "list") nextParams.delete("cases");
    else nextParams.set("cases", next);
    setParams(nextParams, { replace: true });
  };

  useFocusFromUrl((id) => navigate(`/assr/${id}`, { replace: true }));

  const excludeStageParam =
    hideCompleted && stage !== "completed" ? "completed" : undefined;

  const caseFilters: CaseFilters = {
    stage: stage === "ALL" ? undefined : stage,
    search: search || undefined,
    archived_only: showArchived ? 1 : undefined,
    exclude_stage: excludeStageParam,
    assigned_to: myCases && user?.id ? user.id : undefined,
    creditor_code: creditorFilter || undefined,
  };

  const [syncingDo, setSyncingDo] = useState(false);

  /* Every case the filters above match, not one page (owner 2026-10-20: "filter
     sort 跨 pages 处理完"). The column sort and funnel filters then run over all
     of them in the table; the server only sorted ~20 of the 27 columns and the
     funnels filtered the visible page alone. A filtered list is a few hundred
     cases at most (968 in all), read in pages of 200. */
  const list = useQuery<Paginated<AssrCase>>("assr-list",
    (signal) => fetchAllCases(caseFilters, signal),
    [stage, search, showArchived, excludeStageParam, myCases, user?.id, creditorFilter],
    { keepPreviousData: true }
  );
  const searchTransition = useSearchResultTransition({
    inputTerm: search,
    requestTerm: search,
    isFetching: list.fetching,
    isPlaceholderData: list.placeholder,
    hasData: list.data !== null,
    hasError: Boolean(list.error),
  });

  useEffect(() => {
    if (bulkSelected.size === 0) return;
    const visibleIds = new Set((list.data?.data ?? []).map((r) => r.id));
    let changed = false;
    const next = new Set<number>();
    for (const id of bulkSelected) {
      if (visibleIds.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) setBulkSelected(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data?.data]);

  const visibleRows = list.data?.data ?? [];
  const allSelected =
    visibleRows.length > 0 && visibleRows.every((r) => bulkSelected.has(r.id));
  const someSelected =
    !allSelected && visibleRows.some((r) => bulkSelected.has(r.id));

  function toggleAll() {
    if (allSelected) {
      const next = new Set(bulkSelected);
      for (const r of visibleRows) next.delete(r.id);
      setBulkSelected(next);
    } else {
      const next = new Set(bulkSelected);
      for (const r of visibleRows) next.add(r.id);
      setBulkSelected(next);
    }
  }

  function toggleOne(id: number) {
    const next = new Set(bulkSelected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setBulkSelected(next);
  }

  const columns: Column<AssrCase>[] = [
    {
      key: "_select",
      label: "",
      alwaysVisible: true,
      width: "32px",
      renderHeader: () => (
        <span
          onClick={(e) => e.stopPropagation()}
          className="flex items-center justify-center"
        >
          <input
            type="checkbox"
            aria-label={allSelected ? "Deselect all rows" : "Select all rows"}
            checked={allSelected}
            ref={(el) => {
              if (el) el.indeterminate = someSelected;
            }}
            onChange={toggleAll}
            className="cursor-pointer accent-accent"
          />
        </span>
      ),
      render: (r) => (
        <div
          onClick={(e) => {
            e.stopPropagation();
            toggleOne(r.id);
          }}
          className="flex h-full items-center justify-center"
        >
          <input
            type="checkbox"
            checked={bulkSelected.has(r.id)}
            readOnly
            className="accent-accent"
          />
        </div>
      ),
    },
    {
      key: "stage",
      filterable: true,
      label: "Stage",
      render: (r) => {
        const stageText = caseStageLabel(r.stage);
        const sub = assrSubStatus(r.stage, r.sub_status ?? null);
        const subText =
          sub && (r.stage === "pending_supplier_pickup" || assrSubStatusAddsInfo(stageText, sub.label))
            ? sub.label
            : null;
        return (
          <div>
            <div className="flex items-center gap-1.5">
              {r.archived_at && (
                <Badge tone="neutral" variant="outline" className="bg-ink-muted/10">
                  Archived
                </Badge>
              )}
              <StatusDot
                variant={
                  r.stage !== "completed" && r.is_breached === 1
                    ? "error"
                    : stageVariant(r.stage)
                }
                label={stageText}
              />
              {r.stage !== "completed" && (r.is_breached === 1 || r.escalated_at) && (
                <Badge
                  tone="error"
                  variant={r.is_breached === 1 ? "solid" : "outline"}
                  title={
                    r.is_breached === 1
                      ? `SLA breached by ${Math.abs(r.hours_to_deadline ?? 0)}h${r.escalated_at ? " · escalated" : ""}`
                      : `Auto-escalated ${fmtDate(r.escalated_at)} — SLA overdue >24h`
                  }
                >
                  SLA
                </Badge>
              )}
            </div>
            {subText && (
              <div className="mt-0.5 pl-4 text-[10px] font-medium text-ink-muted">
                {subText}
              </div>
            )}
          </div>
        );
      },
      getValue: (r) => {
        const sub = assrSubStatus(r.stage, r.sub_status ?? null);
        return sub ? `${caseStageLabel(r.stage)} — ${sub.label}` : caseStageLabel(r.stage);
      },
      filterSeedValues: ASSR_SUB_STATUSES.pending_supplier_pickup.map(
        (s) => `${caseStageLabel("pending_supplier_pickup")} — ${s.label}`,
      ),
    },
    {
      key: "assr_no",
      filterable: true,
      label: "ASSR No",
      render: (r) => (
        <span className="font-mono text-xs font-medium">
          {r.assr_no}
          {r.company_code && r.company_code !== "HOUZS" && (
            <span className="ml-1.5 rounded bg-bg px-1 py-0.5 font-sans text-[10px] font-semibold text-ink-muted">
              {r.company_code}
            </span>
          )}
        </span>
      ),
      getValue: (r) => r.assr_no,
    },
    {
      key: "complained_date",
      filterable: true,
      label: "Date",
      render: (r) => formatDate(r.complained_date),
      getValue: (r) => formatDate(r.complained_date),
    },
    {
      key: "doc_no",
      filterable: true,
      label: "SO No",
      render: (r) => <span className="font-mono text-xs">{r.doc_no}</span>,
      getValue: (r) => r.doc_no,
    },
    {
      key: "ref_no",
      filterable: true,
      label: "Ref No.",
      render: (r) => <span className="font-mono text-xs">{r.ref_no || "—"}</span>,
      getValue: (r) => r.ref_no,
    },
    {
      key: "do_numbers",
      filterable: true,
      label: "DO No",
      render: (r) => (
        <span className="font-mono text-xs">{r.delivery_order || r.do_numbers || "—"}</span>
      ),
      getValue: (r) => r.delivery_order || r.do_numbers,
    },
    {
      key: "po",
      filterable: true,
      label: "PO",
      render: (r) => <span className="font-mono text-xs">{assrMergedPoText(r) || "—"}</span>,
      getValue: (r) => assrMergedPoText(r),
    },
    {
      key: "customer_name",
      filterable: true,
      label: "Customer",
      render: (r) => (
        <span
          className="block max-w-[180px] truncate"
          title={r.customer_name || undefined}
        >
          {r.customer_name || "—"}
        </span>
      ),
      getValue: (r) => r.customer_name,
    },
    {
      key: "sales_agent",
      filterable: true,
      label: "Salesperson",
      render: (r) => (
        <span className="block max-w-[140px] truncate" title={r.sales_agent || undefined}>
          {r.sales_agent || "—"}
        </span>
      ),
      getValue: (r) => r.sales_agent,
    },
    {
      key: "priority_dwell",
      label: "Priority · Dwell",
      align: "left",
      filterable: true,
      render: (r) => {
        const d = r.days_in_stage;
        const tier =
          d == null || r.stage === "completed"
            ? null
            : d < 7
              ? { label: "On track", text: "text-synced", dot: "bg-synced" }
              : d < 30
                ? { label: "Slow", text: "text-warning-text", dot: "bg-warning-text" }
                : { label: "Stuck", text: "text-err font-semibold", dot: "bg-err" };
        const dotColor = tier ? tier.dot : "bg-ink-muted/40";
        const isHiPri = r.priority === "urgent" || r.priority === "high";
        return (
          <div className="flex items-center gap-2">
            <span
              title={isHiPri ? `${r.priority} priority${tier ? ` · ${tier.label}` : ""}` : tier?.label || undefined}
              className="inline-flex shrink-0 items-center justify-center"
            >
              <span
                className={cn(
                  "h-2.5 w-2.5 rounded-full",
                  dotColor,
                  isHiPri && "ring-2 ring-offset-1 ring-offset-surface ring-err",
                )}
              />
            </span>
            {tier ? (
              <span
                className={cn("text-[11.5px] font-medium", tier.text)}
                title={`In ${caseStageLabel(r.stage)} for ${d} day(s)`}
              >
                {tier.label} <span className="font-mono tabular-nums">{d}d</span>
              </span>
            ) : (
              <span className="text-ink-muted">—</span>
            )}
          </div>
        );
      },
      getValue: (r) => r.days_in_stage ?? -1,
    },
    {
      key: "assigned_to_name",
      filterable: true,
      label: "Assigned To",
      render: (r) =>
        [r.assigned_to_name, r.assigned_to_2_name].filter(Boolean).join(" · ") || "—",
      getValue: (r) =>
        [r.assigned_to_name, r.assigned_to_2_name].filter(Boolean).join(" · ") || null,
    },
    {
      key: "item_code",
      filterable: true,
      label: "Item",
      defaultHidden: true,
      render: (r) => <span className="font-mono text-[11px]">{(r as any).items_codes || r.item_code || "—"}</span>,
      getValue: (r) => (r as any).items_codes || r.item_code,
    },
    {
      key: "complaint_issue",
      label: "Complaint Issue",
      render: (r) =>
        r.complaint_issue ? (
          <span className="block max-w-[280px] truncate text-[12px]" title={r.complaint_issue}>
            {r.complaint_issue}
          </span>
        ) : (
          "—"
        ),
      getValue: (r) => r.complaint_issue || null,
    },
    {
      key: "resolution_method",
      filterable: true,
      label: "Resolution",
      defaultHidden: true,
      render: (r) => (
        <span className="text-[11px] text-ink-secondary">
          {resolutionLabel(r.resolution_method)}
        </span>
      ),
      getValue: (r) => resolutionLabel(r.resolution_method),
    },
    {
      key: "supplier_pickup_at",
      filterable: true,
      label: "Supplier Pickup",
      defaultHidden: true,
      render: (r) => formatDate(r.supplier_pickup_at),
      getValue: (r) => r.supplier_pickup_at,
    },
    {
      key: "items_ready_at",
      filterable: true,
      label: "Items Ready",
      defaultHidden: true,
      render: (r) => formatDate(r.items_ready_at),
      getValue: (r) => r.items_ready_at,
    },
    {
      key: "phone",
      filterable: true,
      label: "Phone",
      defaultHidden: true,
      render: (r) => <span className="font-mono text-xs">{r.phone || "—"}</span>,
      getValue: (r) => r.phone,
    },
    {
      key: "location",
      filterable: true,
      label: "Location",
      defaultHidden: true,
      render: (r) => (
        <span className="block max-w-[160px] truncate" title={r.location || undefined}>
          {r.location || "—"}
        </span>
      ),
      getValue: (r) => r.location,
    },
    {
      key: "service_category",
      filterable: true,
      label: "Service Category",
      defaultHidden: true,
      render: (r) => r.service_category || "—",
      getValue: (r) => r.service_category,
      getFilterValues: (r) => splitCategories(r.service_category),
    },
    {
      key: "issue_category",
      filterable: true,
      label: "Issue Category",
      defaultHidden: true,
      render: (r) => r.issue_category || "—",
      getValue: (r) => r.issue_category,
    },
    {
      key: "creditor_name",
      filterable: true,
      label: "Supplier",
      render: (r) => (
        <span className="block max-w-[160px] truncate" title={r.creditor_name || r.creditor_code || undefined}>
          {r.creditor_name || r.creditor_code || "—"}
        </span>
      ),
      getValue: (r) => r.creditor_name || r.creditor_code,
    },
    ...STAGE_COLUMNS,
  ];

  return (
    <div>
      {creditorFilter && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-accent/30 bg-accent-soft/40 px-3 py-2 text-[12px]">
          <span className="font-semibold uppercase tracking-wider text-accent">
            Filter · Creditor
          </span>
          <span className="font-mono text-ink">{creditorFilter}</span>
          <button
            onClick={() => {
              const next = new URLSearchParams(params);
              next.delete("creditor_code");
              setParams(next, { replace: true });
            }}
            className="ml-auto text-ink-muted hover:text-err"
            aria-label="Clear creditor filter"
          >
            ×
          </button>
        </div>
      )}
      <StageStatStrip
        stage={stage}
        onPick={(v) => { setStage(v); }}
      />

      {/* data-freeze-anchor: on scroll the frozen composition starts HERE —
          the view toggle + table freeze under the page header while the KPI
          cards and stage funnel above scroll away (owner: funnel 不用 freeze,
          "我要滑动到这里freeze着"); see DataTable's frozen-header block. */}
      <div data-freeze-anchor className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="inline-flex overflow-hidden rounded-md border border-border bg-bg/40">
          {([
            { v: "list" as const, label: "List", icon: ListIcon },
            { v: "board" as const, label: "Board", icon: LayoutGrid },
            { v: "calendar" as const, label: "Calendar", icon: CalendarDays },
          ]).map(({ v, label, icon: Icon }) => (
            <button
              key={v}
              type="button"
              onClick={() => setCaseView(v)}
              aria-pressed={caseView === v}
              className={cn(
                "inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold transition-colors",
                caseView === v
                  ? "bg-primary text-white"
                  : "text-ink-muted hover:text-primary"
              )}
            >
              <Icon size={13} />
              {label}
            </button>
          ))}
        </div>
        <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-ink-secondary">
          <input
            type="checkbox"
            checked={!!myCases}
            onChange={(e) => { setMyCases(e.target.checked); }}
            className="accent-accent"
            disabled={!user?.id}
          />
          My cases
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-secondary">
          <input
            type="checkbox"
            checked={!!hideCompleted}
            onChange={(e) => { setHideCompleted(e.target.checked); }}
            className="accent-accent"
            disabled={stage === "completed"}
            title={stage === "completed" ? "Disabled while the Completed stage filter is active" : undefined}
          />
          Hide completed
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-secondary">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => { setShowArchived(e.target.checked); }}
            className="accent-accent"
          />
          Archived
        </label>
        <Button
          variant="ghost"
          icon={<Download size={14} />}
          onClick={async () => {
            try {
              await api.downloadFile(
                `/api/assr/export.csv${buildQuery({
                  stage: stage === "ALL" ? undefined : stage,
                  search,
                  archived_only: showArchived ? 1 : undefined,
                  exclude_stage: excludeStageParam,
                })}`,
                "service-cases.csv"
              );
            } catch (e: any) {
              toast.error(`Export failed: ${e?.message || e}`);
            }
          }}
        >
          Export All
        </Button>
        <Button
          variant="ghost"
          icon={<RefreshCw size={14} className={syncingDo ? "animate-spin" : undefined} />}
          disabled={syncingDo}
          title="Pull the latest Delivery Orders from AutoCount (runs nightly by itself)"
          onClick={async () => {
            setSyncingDo(true);
            try {
              const r = await api.post<{ upserted: number; fetched: number }>(
                "/api/assr/sync-delivery-orders",
                {}
              );
              toast.success(`Delivery orders refreshed — ${r.upserted} of ${r.fetched} brought in`);
              list.reload();
            } catch (e: any) {
              toast.error(e?.message || "Could not get the delivery orders. Try again.");
            } finally {
              setSyncingDo(false);
            }
          }}
        >
          {syncingDo ? "Syncing DO…" : "Sync DO"}
        </Button>
      </div>

      {caseView === "board" && (
        <CasesBoardView filters={caseFilters} onOpen={(id) => navigate(`/assr/${id}`)} />
      )}
      {caseView === "calendar" && (
        <CasesCalendarView filters={caseFilters} onOpen={(id) => navigate(`/assr/${id}`)} />
      )}

      {caseView === "list" && (
      <>
      {bulkSelected.size > 0 && !searchTransition.resultsAreStale && (
        <BulkActionsBar
          count={bulkSelected.size}
          allSelected={allSelected}
          someSelected={someSelected}
          onToggleAll={toggleAll}
          onClear={() => setBulkSelected(new Set())}
          showArchived={showArchived}
          onArchive={async () => {
            if (!await dialog.confirm(`Archive ${bulkSelected.size} case(s)?`)) return;
            try {
              const res = await api.post<{ ok: number; failed: any[] }>(
                "/api/assr/bulk/archive",
                { ids: Array.from(bulkSelected) }
              );
              toast.success(
                `Archived ${res.ok}` + (res.failed.length ? `, ${res.failed.length} failed` : "")
              );
              setBulkSelected(new Set());
              list.reload();
            } catch (e: any) {
              toast.error(e?.message || "Bulk archive failed");
            }
          }}
          onUnarchive={async () => {
            if (!await dialog.confirm(`Restore ${bulkSelected.size} case(s)?`)) return;
            try {
              const res = await api.post<{ ok: number; failed: any[] }>(
                "/api/assr/bulk/unarchive",
                { ids: Array.from(bulkSelected) }
              );
              toast.success(
                `Restored ${res.ok}` + (res.failed.length ? `, ${res.failed.length} failed` : "")
              );
              setBulkSelected(new Set());
              list.reload();
            } catch (e: any) {
              toast.error(e?.message || "Bulk restore failed");
            }
          }}
          onAssignToMe={
            user?.id
              ? async () => {
                  try {
                    const res = await api.post<{ ok: number; failed: any[] }>(
                      "/api/assr/bulk/assign",
                      { ids: Array.from(bulkSelected), assigned_to: user.id }
                    );
                    toast.success(
                      `Assigned ${res.ok}` + (res.failed.length ? `, ${res.failed.length} failed` : "")
                    );
                    setBulkSelected(new Set());
                    list.reload();
                  } catch (e: any) {
                    toast.error(e?.message || "Bulk assign failed");
                  }
                }
              : null
          }
        />
      )}

      <DataTable
        tableId="assr"
        udfTable="assr"
        udfTableLabel="Service Cases"
        exportName="service-cases"
        search={{
          value: search,
          onChange: (v) => { setSearch(v); },
          placeholder: "Search ASSR no, SO no, Ref no, DO no, PO no, customer, salesperson, phone…",
          searching: searchTransition.isSearching,
          countPending: list.loading || list.placeholder || Boolean(list.error) || searchTransition.resultsAreStale,
          scope: "server",
          totalRecords: list.data?.total,
        }}
        resetFilters={{
          active: !!(
            search ||
            stage !== "ALL" ||
            showArchived ||
            myCases ||
            hideCompleted ||
            creditorFilter
          ),
          onReset: () => {
            setSearch("");
            setStage("ALL");
            setShowArchived(false);
            setMyCases(false);
            setHideCompleted(false);
            if (creditorFilter) {
              const next = new URLSearchParams(params);
              next.delete("creditor_code");
              setParams(next, { replace: true });
            }
          },
        }}
        columns={columns}
        mobileCard={{ primary: "customer_name", sub: "assr_no", state: "stage", cells: ["complaint_issue", "priority_dwell", "assigned_to_name", "doc_no"], lead: "_select" }}
        rows={list.data?.data ?? null}
        loading={list.loading || searchTransition.isSearching}
        error={list.error}
        emptyLabel="No service cases"
        getRowKey={(r) => r.id}
        getRowClassName={(r) => (r.archived_at ? "opacity-60" : undefined)}
        onRowClick={(r) => navigate(`/assr/${r.id}`)}
      />
      </>
      )}

      {showCreate && (
        <CreatePanel
          report={null}
          onClose={() => setShowCreate(false)}
          onCreated={(id) => {
            setShowCreate(false);
            navigate(`/assr/${id}`);
            list.reload();
          }}
          toast={toast}
        />
      )}
    </div>
  );
}

// ── Cases · per-stage stat strip ──────────────────────────────
// A card per workflow stage showing how many cases sit there, with
// SLA-breach count as the sub-line (red when any are overdue). Each
// card is a drill-down: click to filter the list/board/calendar to
// that stage, click again to clear back to All. Counts come from the
// shared `/api/assr/summary` aggregate (stage_funnel = archived-excluded
// totals + breach counts); a wide window captures long-open cases.
// One-line captions under the Stage-funnel filter cards (Nick
// 2026-07-23: 每个 stage 下面加 description, e.g. Verification → QC
// issue inspection). Same wording as the detail Workflow funnel.
type StageFunnelRow = { stage: string; total: number; breached: number; sub_return?: number; sub_customer?: number };
type AssrSummary = {
  total?: number;
  active_count?: number;
  breach_count?: number;
  avg_e2e_days?: number | null;
  stage_funnel?: StageFunnelRow[];
};

function StageStatStrip({
  stage,
  onPick,
}: {
  stage: StageFilter;
  onPick: (s: StageFilter) => void;
}) {
  const { can } = useAuth();
  const canReadSummary = can("service_cases.read");
  const q = useQuery<AssrSummary>("/api/assr/summary?since_days=730",
    () => api.get("/api/assr/summary?since_days=730"),
    [],
    { enabled: canReadSummary }
  );

  const retriesRef = useRef(0);
  useEffect(() => {
    if (q.data) {
      retriesRef.current = 0;
      return;
    }
    if (q.error && retriesRef.current < 4) {
      retriesRef.current += 1;
      const id = setTimeout(() => q.reload(), 700);
      return () => clearTimeout(id);
    }
  }, [q.error, q.data, q.reload]);

  const byStage = new Map<string, StageFunnelRow>(
    (q.data?.stage_funnel ?? []).map((r) => [r.stage, r])
  );
  const stages = STAGE_OPTIONS.filter((o) => o.value !== "ALL");
  const ready = !!q.data;
  const allTotal = (q.data?.stage_funnel ?? []).reduce((s, r) => s + r.total, 0);
  const openCount = q.data?.active_count ?? 0;

  const completedCount = byStage.get("completed")?.total ?? 0;
  const breachTotal = q.data?.breach_count ?? 0;
  const sub = (s: string) => (!ready ? (q.loading ? "Loading…" : "Unavailable") : s);

  return (
    <div className="mb-4 space-y-3">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatCard
          label="Open Cases"
          value={ready ? openCount.toLocaleString() : "—"}
          subtitle={sub(`${allTotal.toLocaleString()} total`)}
          rail="bg-primary"
        />
        <StatCard
          label="SLA Risk"
          value={ready ? breachTotal.toLocaleString() : "—"}
          subtitle={sub(breachTotal > 0 ? "needs attention" : "on track")}
          tone={ready && breachTotal > 0 ? "error" : "default"}
          rail={ready && breachTotal > 0 ? "bg-err" : "bg-border-strong"}
        />
        <StatCard
          label="Avg Resolution"
          value={ready && q.data?.avg_e2e_days != null ? `${q.data.avg_e2e_days}d` : "—"}
          subtitle={sub("end-to-end")}
          rail="bg-accent-bright"
        />
        <StatCard
          label="Completed"
          value={ready ? completedCount.toLocaleString() : "—"}
          subtitle={sub("closed cases")}
          rail="bg-synced"
        />
      </div>

      <div className="rounded-xl border border-border bg-surface p-4 shadow-stone">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[13px] font-bold text-ink">Stage funnel</div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {[
            { value: "ALL" as StageFilter, label: "All", desc: "All stages", total: allTotal, breached: stages.reduce((n, st) => n + (byStage.get(st.value)?.breached ?? 0), 0) },
            ...stages.map((s) => {
              const row = byStage.get(s.value);
              const cust = row?.sub_customer ?? 0;
              const ret = row?.sub_return ?? 0;
              const desc =
                s.value === "pending_supplier_pickup" && ready && row?.total
                  ? `${cust} customer pickup · ${row.total - cust - ret} supplier pickup · ${ret} supplier return`
                  : STAGE_FUNNEL_DESC[s.value] ?? "";
              return {
                value: s.value as StageFilter,
                label: s.label,
                desc,
                total: row?.total ?? 0,
                breached: row?.breached ?? 0,
              };
            }),
          ].map((s) => {
            const isActive = stage === s.value;
            const empty = ready && s.total === 0;
            const dot =
              s.breached > 0
                ? "bg-err"
                : empty
                  ? "bg-ink-muted/40"
                  : s.value === "completed"
                    ? "bg-ink-muted"
                    : s.value === "ALL"
                      ? "bg-synced"
                      : "bg-primary";
            return (
              <button
                key={s.value}
                onClick={() => onPick(isActive ? "ALL" : s.value)}
                className={cn(
                  "rounded-lg border px-3.5 py-2.5 text-left transition-colors",
                  isActive
                    ? "border-primary bg-primary-soft"
                    : "border-border bg-surface-2 hover:border-primary/40",
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "font-mono text-[13px] font-bold leading-none",
                      isActive ? "text-primary" : empty ? "text-ink-muted/60" : "text-ink",
                    )}
                  >
                    {ready ? s.total : "—"}
                  </span>
                  <span className={cn("h-1.5 w-1.5 rounded-full", dot)} />
                  {ready && s.breached > 0 && (
                    <span className="rounded-full bg-err px-1.5 py-px font-mono text-[10px] font-bold leading-none text-white" title={`${s.breached} of ${s.total} past the stage's target days`}>
                      {s.breached} overdue
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    "mt-1 block text-[12px] font-semibold leading-tight",
                    empty && !isActive ? "text-ink-muted" : "text-ink",
                  )}
                >
                  {s.label}
                </span>
                {s.desc && (
                  <span className="mt-0.5 block text-[10px] leading-tight text-ink-muted">
                    {s.desc}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}


function CasesBoardView({
  filters,
  onOpen,
}: {
  filters: CaseFilters;
  onOpen: (id: number) => void;
}) {
  const effective: CaseFilters = {
    ...filters,
    exclude_stage: filters.stage === "completed" ? filters.exclude_stage : "completed",
  };
  const q = useQuery<Paginated<AssrCase>>("assr-list-export",
    () => api.get(`/api/assr${buildQuery({ ...effective, page: 1, per_page: 500 })}`),
    [
      effective.stage,
      effective.search,
      effective.archived_only,
      effective.exclude_stage,
      effective.assigned_to,
      effective.creditor_code,
    ]
  );
  const cases = q.data?.data ?? [];
  const total = q.data?.total ?? cases.length;

  const buckets = useMemo(() => {
    const b: Record<Urgency, AssrCase[]> = {
      overdue: [],
      today: [],
      soon: [],
      later: [],
      none: [],
    };
    for (const c of cases) b[caseUrgency(c)].push(c);
    for (const k of URGENCY_ORDER) {
      b[k].sort(
        (a, z) =>
          (a.hours_to_deadline ?? Number.POSITIVE_INFINITY) -
          (z.hours_to_deadline ?? Number.POSITIVE_INFINITY)
      );
    }
    return b;
  }, [cases]);

  if (q.loading) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {URGENCY_ORDER.map((u) => (
          <div
            key={u}
            className="h-64 animate-pulse rounded-lg border border-border bg-surface-dim/40"
          />
        ))}
      </div>
    );
  }
  if (q.error) {
    return (
      <EmptyState
        message="Couldn't load cases"
        description={q.error}
        icon={<LayoutGrid size={24} />}
      />
    );
  }
  if (cases.length === 0) {
    return (
      <EmptyState
        message="No open cases"
        description="Nothing matches the current filters."
        icon={<LayoutGrid size={24} />}
      />
    );
  }

  return (
    <div>
      {total > cases.length && (
        <p className="mb-2 text-[11px] text-ink-muted">
          Showing the first {cases.length} of {total} cases — narrow the
          filters to see the rest.
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {URGENCY_ORDER.map((u) => {
          const meta = URGENCY_META[u];
          const items = buckets[u];
          return (
            <div
              key={u}
              className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface-dim/40"
            >
              <div
                className="flex items-center gap-2 border-b border-border px-3 py-2"
                style={{ borderTop: `2px solid ${meta.hex}` }}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: meta.hex }}
                />
                <span
                  className="text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: meta.text }}
                  title={meta.hint}
                >
                  {meta.label}
                </span>
                <span className="ml-auto font-mono text-[11px] font-bold text-ink-muted">
                  {items.length}
                </span>
              </div>
              <div className="flex-1 space-y-2 p-2">
                {items.length === 0 ? (
                  <p className="px-1 py-4 text-center text-[11px] text-ink-muted/70">
                    Nothing here
                  </p>
                ) : (
                  items.map((c) => (
                    <CaseCard key={c.id} c={c} onOpen={onOpen} />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CaseCard({ c, onOpen }: { c: AssrCase; onOpen: (id: number) => void }) {
  const u = caseUrgency(c);
  const meta = URGENCY_META[u];
  const countdown = formatCountdown(c.hours_to_deadline);
  return (
    <button
      type="button"
      onClick={() => onOpen(c.id)}
      style={{ borderLeftColor: meta.hex }}
      className="block w-full rounded-md border border-border border-l-[3px] bg-surface px-3 py-2.5 text-left shadow-stone transition hover:-translate-y-px hover:border-accent/40 hover:shadow-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <span className="whitespace-nowrap font-mono text-[11px] font-semibold text-ink">
          {c.assr_no}
        </span>
        {countdown && c.stage !== "completed" && (
          <span
            className="shrink-0 whitespace-nowrap text-[10px] font-semibold"
            style={{ color: meta.text }}
          >
            {countdown}
          </span>
        )}
      </div>
      <div className="mt-1 truncate text-[12px] font-medium text-ink">
        {c.customer_name || "—"}
      </div>
      {c.item_code && (
        <div className="truncate font-mono text-[10px] text-ink-muted">
          {c.item_code}
        </div>
      )}
      <div className="mt-1.5 flex items-center gap-1.5">
        <span className={cn("h-2 w-2 shrink-0 rounded-full", priorityColor(c.priority))} />
        <span className="truncate text-[10px] text-ink-secondary">
          {caseStageLabel(c.stage)}
        </span>
        {c.assigned_to_name && (
          <span className="ml-auto truncate text-[10px] text-ink-muted">
            {c.assigned_to_name}
          </span>
        )}
      </div>
    </button>
  );
}


export function CasesCalendarView({
  filters,
  onOpen,
}: {
  filters: CaseFilters;
  onOpen: (id: number) => void;
}) {
  const [params, setParams] = useSearchParams();
  const basis: "deadline" | "reported" =
    params.get("cbasis") === "deadline" ? "deadline" : "reported";

  function patch(next: Record<string, string>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === "") p.delete(k);
      else p.set(k, v);
    }
    setParams(p, { replace: true });
  }

  const today = useToday();
  const monthStr = params.get("cmonth") || "";
  const anchor = useMemo(() => {
    if (/^\d{4}-\d{2}$/.test(monthStr)) {
      return new Date(Number(monthStr.slice(0, 4)), Number(monthStr.slice(5, 7)) - 1, 1);
    }
    return new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 1);
  }, [monthStr, today]);

  const setAnchor = (d: Date) => {
    const thisMonth = d.getFullYear() === Number(today.slice(0, 4)) && d.getMonth() + 1 === Number(today.slice(5, 7));
    if (thisMonth) return patch({ cmonth: "" });
    patch({ cmonth: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` });
  };

  const effective: CaseFilters = {
    ...filters,
    exclude_stage: filters.stage === "completed" ? filters.exclude_stage : "completed",
  };

  const gridFirst = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const gridLead = (gridFirst.getDay() + 6) % 7;
  const winStart = new Date(gridFirst);
  winStart.setDate(gridFirst.getDate() - gridLead);
  const winEnd = new Date(winStart);
  winEnd.setDate(winStart.getDate() + 41);
  const fromISO = isoLocal(winStart);
  const toISO = isoLocal(winEnd);
  const dateField = basis === "deadline" ? "deadline" : "reported";

  const q = useQuery<Paginated<AssrCase>>("assr-list-date-range",
    () =>
      api.get(
        `/api/assr${buildQuery({
          ...effective,
          from: fromISO,
          to: toISO,
          date_field: dateField,
          page: 1,
          per_page: 500,
        })}`
      ),
    [
      effective.stage,
      effective.search,
      effective.archived_only,
      effective.exclude_stage,
      effective.assigned_to,
      effective.creditor_code,
      fromISO,
      toISO,
      dateField,
    ]
  );
  const cases = q.data?.data ?? [];
  const total = q.data?.total ?? cases.length;

  const byDate = useMemo(() => {
    const m = new Map<string, AssrCase[]>();
    for (const c of cases) {
      const raw =
        basis === "reported" ? c.complained_date : c.deadline_at || c.complained_date;
      if (!raw) continue;
      const key = raw.slice(0, 10);
      const arr = m.get(key);
      if (arr) arr.push(c);
      else m.set(key, [c]);
    }
    for (const arr of m.values()) {
      arr.sort(
        (a, z) =>
          URGENCY_ORDER.indexOf(caseUrgency(a)) - URGENCY_ORDER.indexOf(caseUrgency(z)) ||
          (a.hours_to_deadline ?? Number.POSITIVE_INFINITY) -
            (z.hours_to_deadline ?? Number.POSITIVE_INFINITY)
      );
    }
    return m;
  }, [cases, basis]);

  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const startOffset = (first.getDay() + 6) % 7;
  const gridStart = new Date(first);
  gridStart.setDate(first.getDate() - startOffset);
  const cells: { date: Date; iso: string; inMonth: boolean }[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push({ date: d, iso: isoLocal(d), inMonth: d.getMonth() === anchor.getMonth() });
  }
  const monthLabel = anchor.toLocaleDateString("en-GB", { month: "2-digit", year: "numeric" });

  const gridRef = useRef<HTMLDivElement>(null);
  const wheelTsRef = useRef(0);
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const setAnchorRef = useRef(setAnchor);
  setAnchorRef.current = setAnchor;
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - wheelTsRef.current < 380) return;
      wheelTsRef.current = now;
      const d = new Date(anchorRef.current);
      d.setMonth(d.getMonth() + (e.deltaY > 0 ? 1 : -1));
      setAnchorRef.current(d);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const [hover, setHover] = useState<{ c: AssrCase; x: number; y: number } | null>(null);
  const [dayModal, setDayModal] = useState<string | null>(null);

  const MAX_CHIPS = 3;
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              const d = new Date(anchor);
              d.setMonth(d.getMonth() - 1);
              setAnchor(d);
            }}
            className="rounded-md border border-border bg-surface p-1.5 text-ink-muted transition hover:border-accent/40 hover:text-accent"
            aria-label="Previous month"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            onClick={() => {
              const d = new Date(anchor);
              d.setMonth(d.getMonth() + 1);
              setAnchor(d);
            }}
            className="rounded-md border border-border bg-surface p-1.5 text-ink-muted transition hover:border-accent/40 hover:text-accent"
            aria-label="Next month"
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <h2 className="font-display text-lg font-semibold text-ink">{monthLabel}</h2>
        <button
          type="button"
          onClick={() => patch({ cmonth: "" })}
          className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary transition hover:border-accent/40 hover:text-accent"
        >
          Today
        </button>

        <div className="ml-auto inline-flex overflow-hidden rounded-md border border-border bg-bg/40 text-[10.5px] font-semibold">
          {([
            { v: "reported", label: "Reported date" },
            { v: "deadline", label: "SLA deadline" },
          ] as const).map(({ v, label }) => (
            <button
              key={v}
              type="button"
              onClick={() => patch({ cbasis: v === "reported" ? "" : v })}
              aria-pressed={basis === v}
              className={cn(
                "px-2.5 py-1.5 transition-colors",
                basis === v ? "bg-accent text-white" : "text-ink-muted hover:text-accent"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {URGENCY_ORDER.map((u) => (
          <span key={u} className="inline-flex items-center gap-1.5 text-[10.5px] text-ink-secondary">
            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: URGENCY_META[u].hex }} />
            {URGENCY_META[u].label}
          </span>
        ))}
        <span className="ml-auto text-[10.5px] text-ink-muted">Scroll to change month</span>
      </div>

      {q.error ? (
        <EmptyState message="Couldn't load cases" description={q.error} icon={<CalendarDays size={24} />} />
      ) : (
        <>
          {total > cases.length && (
            <p className="mb-2 text-[11px] text-ink-muted">
              Showing the first {cases.length} of {total} cases — narrow the filters to see the rest.
            </p>
          )}
          <div
            ref={gridRef}
            className={cn(
              "overflow-hidden rounded-lg border border-border bg-surface",
              q.loading && "animate-pulse opacity-60"
            )}
          >
            <div className="grid grid-cols-7 border-b border-border bg-surface-dim/60">
              {WEEKDAYS.map((d) => (
                <div
                  key={d}
                  className="px-2 py-1.5 text-center text-[10px] font-semibold uppercase tracking-wider text-ink-muted"
                >
                  {d}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {cells.map((cell, i) => {
                const items = byDate.get(cell.iso) ?? [];
                const isToday = cell.iso === today;
                return (
                  <div
                    key={cell.iso}
                    className={cn(
                      "min-h-[104px] border-b border-r border-border/70 p-1.5",
                      i % 7 === 6 && "border-r-0",
                      i >= 35 && "border-b-0",
                      !cell.inMonth && "bg-surface-dim/40"
                    )}
                  >
                    {cell.inMonth && (
                      <>
                        <div className="mb-1 flex items-center justify-between">
                          <span
                            className={cn(
                              "inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[11px] font-semibold",
                              isToday
                                ? "bg-accent text-white"
                                : "text-ink-secondary"
                            )}
                          >
                            {cell.date.getDate()}
                          </span>
                          {items.length > 0 && (
                            <span className="font-mono text-[9px] text-ink-muted">
                              {items.length}
                            </span>
                          )}
                        </div>
                        <div className="space-y-1">
                          {items.slice(0, MAX_CHIPS).map((c) => {
                            const meta = URGENCY_META[caseUrgency(c)];
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => onOpen(c.id)}
                                onMouseEnter={(e) =>
                                  setHover({ c, x: e.clientX, y: e.clientY })
                                }
                                onMouseMove={(e) =>
                                  setHover({ c, x: e.clientX, y: e.clientY })
                                }
                                onMouseLeave={() => setHover(null)}
                                style={{ background: meta.tint, borderLeft: `3px solid ${meta.hex}` }}
                                className="block w-full truncate rounded-[4px] px-1.5 py-1 text-left text-[10.5px] font-medium leading-tight text-ink transition hover:-translate-y-px"
                                title={`${c.assr_no} · ${c.customer_name || ""}`}
                              >
                                <span className="font-mono text-[9.5px] text-ink-muted">
                                  {c.assr_no}
                                </span>{" "}
                                {c.customer_name || "—"}
                              </button>
                            );
                          })}
                          {items.length > MAX_CHIPS && (
                            <button
                              type="button"
                              onClick={() => setDayModal(cell.iso)}
                              className="w-full rounded-[4px] px-1.5 py-0.5 text-left text-[10px] font-semibold text-accent hover:bg-accent-soft/40"
                            >
                              +{items.length - MAX_CHIPS} more
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {hover && <CaseChipPopover info={hover} basis={basis} />}

      {dayModal && (
        <CaseDayModal
          iso={dayModal}
          cases={byDate.get(dayModal) ?? []}
          basis={basis}
          onClose={() => setDayModal(null)}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

function CaseChipPopover({
  info,
  basis,
}: {
  info: { c: AssrCase; x: number; y: number };
  basis: "deadline" | "reported";
}) {
  const { c, x, y } = info;
  const meta = URGENCY_META[caseUrgency(c)];
  const countdown = formatCountdown(c.hours_to_deadline);
  const left = Math.min(x + 14, window.innerWidth - 272);
  const top = Math.min(y + 14, window.innerHeight - 220);
  return createPortal(
    <div
      className="pointer-events-none fixed z-[70] w-64 rounded-lg border border-border bg-surface p-3 shadow-xl"
      style={{ left, top }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12px] font-semibold text-ink">{c.assr_no}</span>
        <span
          className="rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider"
          style={{ background: meta.tint, color: meta.text }}
        >
          {c.stage === "completed" ? "Completed" : meta.label}
        </span>
      </div>
      <div className="mt-1.5 text-[13px] font-semibold text-ink">
        {c.customer_name || "—"}
      </div>
      <div className="mt-2 space-y-1 text-[11px] text-ink-secondary">
        <div className="flex justify-between gap-2">
          <span className="text-ink-muted">Stage</span>
          <span className="text-right">{caseStageLabel(c.stage)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-ink-muted">Priority</span>
          <span className="capitalize">{c.priority}</span>
        </div>
        {c.item_code && (
          <div className="flex justify-between gap-2">
            <span className="text-ink-muted">Item</span>
            <span className="font-mono text-right">{c.item_code}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-ink-muted">
            {basis === "reported" ? "Reported" : "SLA due"}
          </span>
          <span className="text-right">
            {formatDate(basis === "reported" ? c.complained_date : c.deadline_at)}
            {countdown && c.stage !== "completed" && basis === "deadline" && (
              <span className="ml-1" style={{ color: meta.text }}>
                ({countdown})
              </span>
            )}
          </span>
        </div>
        {c.assigned_to_name && (
          <div className="flex justify-between gap-2">
            <span className="text-ink-muted">Assigned</span>
            <span className="text-right">{c.assigned_to_name}</span>
          </div>
        )}
      </div>
      {c.complaint_issue && (
        <p className="mt-2 line-clamp-3 border-t border-border pt-2 text-[11px] text-ink-secondary">
          {c.complaint_issue}
        </p>
      )}
    </div>,
    document.body
  );
}

function CaseDayModal({
  iso,
  cases,
  basis,
  onClose,
  onOpen,
}: {
  iso: string;
  cases: AssrCase[];
  basis: "deadline" | "reported";
  onClose: () => void;
  onOpen: (id: number) => void;
}) {
  const label = `${new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long" })} ${fmtDate(iso)}`;
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-ink/30 p-4 backdrop-blur-sm sm:p-10"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-border bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
              {basis === "reported" ? "Reported" : "SLA due"} · {cases.length} case
              {cases.length === 1 ? "" : "s"}
            </div>
            <h3 className="font-display text-sm font-semibold text-ink">{label}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-muted transition hover:bg-surface-dim hover:text-ink"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>
        <div className="max-h-[60vh] space-y-2 overflow-y-auto p-3">
          {cases.map((c) => (
            <CaseCard
              key={c.id}
              c={c}
              onOpen={(id) => {
                onClose();
                onOpen(id);
              }}
            />
          ))}
        </div>
      </div>
    </div>,
    document.body
  );
}


function BulkActionsBar({
  count,
  allSelected,
  someSelected,
  onToggleAll,
  onClear,
  showArchived,
  onArchive,
  onUnarchive,
  onAssignToMe,
}: {
  count: number;
  allSelected: boolean;
  someSelected: boolean;
  onToggleAll: () => void;
  onClear: () => void;
  showArchived: boolean;
  onArchive: () => void;
  onUnarchive: () => void;
  onAssignToMe: (() => void) | null;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-3 rounded-md border border-accent/30 bg-accent-soft/30 px-3 py-2 text-[12px]">
      <label className="inline-flex items-center gap-1.5 font-semibold text-ink">
        <input
          type="checkbox"
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = someSelected;
          }}
          onChange={onToggleAll}
          className="accent-accent"
        />
        {count} selected
      </label>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {onAssignToMe && (
          <button
            onClick={onAssignToMe}
            className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-accent/40"
          >
            Assign to me
          </button>
        )}
        {showArchived ? (
          <button
            onClick={onUnarchive}
            className="rounded-md border border-synced/40 bg-synced/5 px-2.5 py-1 text-[11px] font-semibold text-synced hover:bg-synced/10"
          >
            Restore
          </button>
        ) : (
          <button
            onClick={onArchive}
            className="rounded-md border border-err/40 bg-surface px-2.5 py-1 text-[11px] font-semibold text-err hover:bg-err/5"
          >
            Archive
          </button>
        )}
        <button
          onClick={onClear}
          className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink"
        >
          Clear
        </button>
      </div>
    </div>
  );
}


// ── SO-No editor with the create-form's SO search (Nick 2026-07-14:
// "edit SO 的时候需要和 create case 的 search 功能一样"). Debounced
// typeahead against /search-so (the local SO mirror); picking a hit
// saves it — the backend then re-matches customer info. Typing a value
// the mirror doesn't know (post-disconnect SOs) still saves on blur.
// ── "Pull from AutoCount" affordance ──────────────────────────
// The service-case SO search reads ONLY the local `sales_orders` mirror,
// which the incremental AutoCount pull (getSince) can miss — a valid SO can
// simply be absent (sync-gap docs; see backend POST /assr/resync-so). When a
// search yields no hit but the typed value looks like a full SO doc number,
// this offers a one-click backfill: pull that doc on demand (getSingle →
// upsert) and hand the resolved doc_no back so the caller selects it and
// triggers the customer re-match. Only renders for the SO-doc shape so partial
// / name queries (which getSingle can't resolve) never show it.
const SO_DOC_RE = /^SO-\d{4,6}$/i;

function PullFromAutoCount({
  query,
  onPulled,
}: {
  query: string;
  onPulled: (docNo: string) => void | Promise<void>;
}) {
  const doc = query.trim().toUpperCase();
  const [state, setState] = useState<"idle" | "pulling" | "error">("idle");
  const [msg, setMsg] = useState<string | null>(null);
  if (!SO_DOC_RE.test(doc)) return null;

  async function pull() {
    setState("pulling");
    setMsg(null);
    try {
      const res = await api.post<{ ok: boolean; region: string; mirrored: { doc_no: string } | null }>(
        `/api/assr/resync-so/${encodeURIComponent(doc)}`
      );
      await onPulled(res.mirrored?.doc_no || doc);
      setState("idle");
    } catch (e) {
      const status = (e as { status?: number } | null)?.status;
      setMsg(
        status === 404
          ? `${doc} isn't in AutoCount.`
          : status === 422
            ? `${doc} isn't a West/East-Malaysia/SG sales order.`
            : "Couldn't reach AutoCount — try again."
      );
      setState("error");
    }
  }

  return (
    <div className="mt-1.5 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10.5px] text-ink-muted">Not in the SO list yet.</span>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={pull}
          disabled={state === "pulling"}
          className={cn(
            "inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1",
            "text-[10.5px] font-medium text-ink transition-colors hover:bg-accent-soft/20 disabled:opacity-60"
          )}
        >
          {state === "pulling" ? (
            <RefreshCw size={11} className="animate-spin" />
          ) : (
            <Download size={11} />
          )}
          {state === "pulling" ? "Pulling…" : `Pull ${doc} from AutoCount`}
        </button>
      </div>
      {msg && <span className="text-[10.5px] text-err">{msg}</span>}
    </div>
  );
}

function SoNoSearchEdit({
  value,
  onSave,
}: {
  value: string | null | undefined;
  onSave: (v: string | null) => Promise<void> | void;
}) {
  const current = value == null ? "" : String(value);
  const [draft, setDraft] = useState(current);
  const [status, setStatus] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [suggestions, setSuggestions] = useState<
    { doc_no: string; ref: string | null; debtor_name: string | null; phone: string | null; doc_date: string | null }[]
  >([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraft(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  useEffect(() => {
    const q = draft.trim();
    if (q.length < 2 || q === current) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const handle = setTimeout(async () => {
      try {
        const res = await api.get<{ results: typeof suggestions }>(
          `/api/assr/search-so?q=${encodeURIComponent(q)}`
        );
        setSuggestions(res.results);
      } catch {
        setSuggestions([]);
      } finally {
        setSearching(false);
      }
    }, 200);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, current]);

  const rect = useAnchoredPanel(inputRef, suggestions.length > 0, SO_SUGGEST_MAX_H);

  async function commit(next: string) {
    setSuggestions([]);
    if (next === current) return;
    setStatus("saving");
    try {
      await onSave(next || null);
      setStatus("ok");
      setTimeout(() => setStatus("idle"), 1500);
    } catch {
      setStatus("error");
    }
  }

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <label className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
          SO No
        </label>
        {status === "saving" && (
          <span className="text-[9px] font-medium uppercase tracking-wider text-accent">saving…</span>
        )}
        {status === "ok" && <Check size={12} className="text-synced" />}
        {status === "error" && <X size={12} className="text-err" />}
      </div>
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && commit(draft.trim())}
        onBlur={() => commit(draft.trim())}
        placeholder="SO #, reference, or customer name…"
        className={cn(
          "w-full rounded-md border bg-surface px-3 py-2 font-mono text-[13px] text-ink outline-none transition-colors",
          "focus:border-primary focus:ring-2 focus:ring-primary/20",
          status === "error" ? "border-err" : "border-border"
        )}
      />
      <div className="mt-1 text-[10.5px] text-ink-muted">
        {searching
          ? "Searching…"
          : "Pick a result to re-match customer info from the SO."}
      </div>
      {!searching &&
        draft.trim().length >= 2 &&
        draft.trim() !== current &&
        suggestions.length === 0 && (
          <PullFromAutoCount
            query={draft}
            onPulled={(d) => {
              setDraft(d);
              return commit(d);
            }}
          />
        )}
      {rect &&
        createPortal(
          <div
            style={{ ...anchoredPanelStyle(rect), width: Math.max(rect.width, 320), zIndex: 60 }}
            className="overflow-auto rounded-md border border-border bg-surface shadow-lg"
          >
            {suggestions.map((s) => (
              <button
                key={s.doc_no}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDraft(s.doc_no);
                  commit(s.doc_no);
                }}
                className="flex w-full flex-col gap-0.5 border-b border-border/60 px-3 py-2 text-left text-[12px] last:border-b-0 hover:bg-accent-soft/20"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-ink">{s.doc_no}</span>
                  {s.ref && (
                    <span className="rounded bg-bg px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">
                      ref: {s.ref}
                    </span>
                  )}
                  {s.doc_date && <span className="ml-auto text-[10px] text-ink-muted">{s.doc_date}</span>}
                </div>
                {(s.debtor_name || s.phone) && (
                  <div className="text-[11px] text-ink-secondary">
                    {s.debtor_name ?? ""}
                    {s.debtor_name && s.phone ? " · " : ""}
                    {formatPhone(s.phone)}
                  </div>
                )}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}

function CategoryChips({
  options,
  value,
  onChange,
  disabled,
}: {
  options: string[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {categoryChipList(options, value).map((n) => {
        const on = value.includes(n);
        return (
          <button
            key={n}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => onChange(toggleCategory(value, n))}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
              on
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-surface text-ink-muted hover:border-primary/40 hover:text-ink"
            }`}
          >
            {n}
          </button>
        );
      })}
    </div>
  );
}

/** The New Service Case form filled from a delivery crew's report: the office
 *  checks it, and only Create Case opens the case (owner 2026-12-16). */
export function NewCaseFromReport({ issueId, onClose, onCreated }: {
  issueId: string;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const toast = useToast();
  const draft = useServiceCaseDraft(issueId);
  const report = draft.data;
  if (report && report.assr_case_id === null) {
    return <CreatePanel report={report} onClose={onClose} onCreated={onCreated} toast={toast} />;
  }
  const caseId = report?.assr_case_id ?? null;
  return (
    <Panel open onClose={onClose} title="New Service Case" width={560} centered>
      {draft.isError ? (
        <div className="space-y-3 text-[13px]">
          <p role="alert" className="text-err">{draft.error.message}</p>
          <Button variant="secondary" onClick={() => { void draft.refetch(); }}>Try again</Button>
        </div>
      ) : caseId !== null ? (
        <div className="space-y-3 text-[13px] text-ink">
          <p>Service case {report?.assr_no ?? caseId} was already opened for this report.</p>
          <Button variant="primary" onClick={() => onCreated(caseId)}>Open the case</Button>
        </div>
      ) : (
        <p className="text-[13px] text-ink-muted">Loading the report…</p>
      )}
    </Panel>
  );
}

function CreatePanel({
  report,
  onClose,
  onCreated,
  toast,
}: {
  report: ServiceCaseDraft | null;
  onClose: () => void;
  onCreated: (id: number) => void;
  toast: ReturnType<typeof useToast>;
}) {
  const { can } = useAuth();
  const { touched: formTouched, markTouched, allowLeave, guardedBack: guardedClose } = useFormGuard(onClose);
  const reportSo = report?.doc_no ?? null;
  const [docNo, setDocNo] = useState(reportSo ?? "");
  const [soSuggestions, setSoSuggestions] = useState<
    { doc_no: string; ref: string | null; debtor_name: string | null; phone: string | null; doc_date: string | null; sales_agent: string | null; company_code?: string | null; case_count?: number; open_case_count?: number }[]
  >([]);
  // Existing-case duplicate warning (owner 2026-07-27: duplicates keep
  // getting raised because intake can't see an SO's earlier cases).
  // Fetched whenever an SO is picked or looked up; tagged with the
  // doc_no it answers so a stale response never labels a different SO.
  const [existingCases, setExistingCases] = useState<{
    docNo: string;
    cases: {
      id: number; assr_no: string; doc_no: string; stage: string | null;
      status: string | null; complaint_issue: string | null;
      complained_date: string | null; created_at: string | null;
      item_code: string | null; created_by_name: string | null;
    }[];
  } | null>(null);
  const [pickedDocNo, setPickedDocNo] = useState<string | null>(reportSo);
  const [searchingSO, setSearchingSO] = useState(false);
  const soInputRef = useRef<HTMLInputElement | null>(null);
  const [lookupItems, setLookupItems] = useState<{ item_code: string; item_description: string | null; qty?: number }[] | null>(null);
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [itemQty, setItemQty] = useState<Record<string, number>>({});
  const [issue, setIssue] = useState(report?.complaint_issue ?? "");
  const [issueCategory, setIssueCategory] = useState<string>(report?.issue_category ?? "");
  const [customCategory, setCustomCategory] = useState("");
  const stillNeeded = missingCaseFields([["SO number", docNo], ["issue description", issue], ["issue category", issueCategory === OTHER_SENTINEL ? customCategory : issueCategory]]);
  const [lookingUp, setLookingUp] = useState(reportSo !== null);
  const [submitting, setSubmitting] = useState(false);
  const [customerInfo, setCustomerInfo] = useState<{ name?: string; phone?: string; location?: string } | null>(
    reportSo ? { name: report?.customer_name ?? undefined, phone: report?.phone ?? undefined } : null,
  );
  const [refNo, setRefNo] = useState(report?.ref_no ?? "");
  const [customerEmail, setCustomerEmail] = useState("");
  const [serviceCategories, setServiceCategories] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const issueCategoriesQ = useQuery<{ data: { slug: string; name: string }[] }>("/api/assr/lookups/issue-categories",
    () => api.get("/api/assr/lookups/issue-categories"),
    [],
    LOOKUP_CACHE,
  );
  const issueCatNames = issueCategoriesQ.data?.data.map((r) => r.name) ?? [];
  const issueCatOptions = [...new Set([
    ...(issueCatNames.length ? issueCatNames : ASSR_ISSUE_CATEGORIES),
    ...(report?.issue_category ? [report.issue_category] : []),
  ])];
  const productCategoriesQ = useQuery<{ data: { slug: string; name: string }[] }>(ASSR_PRODUCT_CATEGORIES_ENDPOINT,
    () => api.get(ASSR_PRODUCT_CATEGORIES_ENDPOINT),
    [],
    LOOKUP_CACHE,
  );
  const productCategoryOptions =
    productCategoriesQ.data?.data.map((r) => r.name) ?? [];

  const MAX_FILES = 5;
  const MAX_SIZE = 5 * 1024 * 1024;
  const ALLOWED_EXT = new Set(["jpg", "jpeg", "png", "webp", "mp4", "pdf"]);

  function addFiles(picked: FileList | null) {
    if (!picked || picked.length === 0) return;
    const next: File[] = [];
    for (const f of Array.from(picked)) {
      const ext = f.name.split(".").pop()?.toLowerCase() || "";
      if (!ALLOWED_EXT.has(ext)) {
        toast.error(`${f.name}: unsupported type`);
        continue;
      }
      if (f.size > MAX_SIZE) {
        toast.error(`${f.name}: exceeds 5MB`);
        continue;
      }
      next.push(f);
    }
    setFiles((prev) => [...prev, ...next].slice(0, MAX_FILES));
  }

  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  useStrayFileDropGuard();

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const blobs = clipboardFiles(e);
      if (blobs.length === 0) return;
      e.preventDefault();
      const dt = new DataTransfer();
      blobs.forEach((b) => dt.items.add(b));
      addFiles(dt.files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchExistingCases(d: string) {
    try {
      const res = await api.get<{ cases: NonNullable<typeof existingCases>["cases"] }>(
        `/api/assr/so-cases/${encodeURIComponent(d)}`
      );
      setExistingCases({ docNo: d, cases: res.cases ?? [] });
    } catch {
      setExistingCases(null);
    }
  }

  async function lookup() {
    if (!docNo.trim()) return;
    setLookingUp(true);
    setLookupItems(null);
    void fetchExistingCases(docNo.trim());
    try {
      const res = await api.get<{ items: { item_code: string; item_description: string | null; qty?: number }[] }>(
        `/api/assr/lookup-items/${encodeURIComponent(docNo.trim())}`
      );
      setLookupItems(res.items);
      setSelectedItems(new Set());
      setItemQty({});
    } catch (e: any) {
      toast.error(`Lookup failed: ${e?.message || e}`);
    } finally {
      setLookingUp(false);
    }
  }

  useEffect(() => {
    if (reportSo) void lookup();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the report's own order, read once when its form opens
  }, []);

  useEffect(() => {
    const q = docNo.trim();
    if (q.length < 2 || pickedDocNo === q) {
      setSoSuggestions([]);
      setSearchingSO(false);
      return;
    }
    setSearchingSO(true);
    const handle = setTimeout(async () => {
      try {
        const res = await api.get<{
          results: { doc_no: string; ref: string | null; debtor_name: string | null; phone: string | null; doc_date: string | null; sales_agent: string | null }[];
        }>(`/api/assr/search-so?q=${encodeURIComponent(q)}`);
        setSoSuggestions(res.results);
      } catch {
        setSoSuggestions([]);
      } finally {
        setSearchingSO(false);
      }
    }, 200);
    return () => clearTimeout(handle);
  }, [docNo, pickedDocNo]);

  const dropdownRect = useAnchoredPanel(
    soInputRef,
    soSuggestions.length > 0 && pickedDocNo !== docNo.trim(),
    SO_SUGGEST_MAX_H,
  );

  function pickSuggestion(s: { doc_no: string; ref?: string | null; debtor_name: string | null; phone: string | null }) {
    setDocNo(s.doc_no);
    setPickedDocNo(s.doc_no);
    setSoSuggestions([]);
    void fetchExistingCases(s.doc_no);
    setCustomerInfo({ name: s.debtor_name ?? undefined, phone: s.phone ?? undefined });
    if (s.ref && !refNo.trim()) setRefNo(s.ref);
    setLookupItems(null);
    setSelectedItems(new Set());
    setItemQty({});
    setTimeout(() => {
      void (async () => {
        setLookingUp(true);
        try {
          const res = await api.get<{ items: { item_code: string; item_description: string | null; qty?: number }[] }>(
            `/api/assr/lookup-items/${encodeURIComponent(s.doc_no)}`
          );
          setLookupItems(res.items);
        } catch (e: any) {
          toast.error(`Lookup failed: ${e?.message || e}`);
        } finally {
          setLookingUp(false);
        }
      })();
    }, 0);
  }

  async function submit() {
    if (!docNo.trim() || !issue.trim()) return;
    const items = [...selectedItems].map((code) => {
      const found = lookupItems?.find((i) => i.item_code === code);
      const chosen = itemQty[code];
      return {
        item_code: code,
        item_description: found?.item_description ?? null,
        qty: chosen && chosen > 0 ? chosen : found?.qty && found.qty > 0 ? found.qty : 1,
      };
    });
    // Owner 2026-07-22 — items MAY be empty. A Service Case is not always
    // about a defective product (driver damaged customer's floor, lorry
    // problem etc.); the backend accepts items=[] for exactly this reason.
    // Resolve the chosen issue category. "Other" requires the user to
    // have typed a custom label; otherwise we send null.
    let resolvedCategory: string | null = null;
    if (issueCategory === OTHER_SENTINEL) {
      const trimmed = customCategory.trim();
      resolvedCategory = trimmed || null;
    } else if (issueCategory) {
      resolvedCategory = issueCategory;
    }

    setSubmitting(true);
    try {
      const res = await api.post<{ assr_no: string; id: number }>("/api/assr", {
        doc_no: docNo.trim(),
        items,
        complaint_issue: issue.trim(),
        issue_category: resolvedCategory,
        ref_no: refNo.trim() || null,
        customer_email: customerEmail.trim() || null,
        service_category: serviceCategories.length ? serviceCategories : null,
        ...(report ? { delivery_issue_id: report.id } : {}),
      });

      if (files.length > 0) {
        setUploadProgress({ done: 0, total: files.length });
        let failed = 0;
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          try {
            await uploadAssrAttachment(res.id, file, "complaint");
          } catch (err) {
            failed++;
            console.warn(`Upload failed for ${file.name}`, err);
          }
          setUploadProgress({ done: i + 1, total: files.length });
        }
        if (failed > 0) {
          toast.error(`Created ${res.assr_no}, but ${failed} file(s) failed to upload`);
        } else {
          toast.success(`Created ${res.assr_no} with ${files.length} attachment(s)`);
        }
      } else {
        toast.success(`Created ${res.assr_no}`);
      }

      allowLeave(); onCreated(res.id);
    } catch (e: any) {
      // Duplicate-open-case guard (owner 2026-07-22) — the server returns 409
      // with { error: 'duplicate_open_case', message, existing:[{id, items,
      // ...}] } when any picked item is already attached to an open case on
      // this SO. Surface the friendly message rather than the raw "Failed:"
      // so staff know to add to the existing case instead.
      const errCode = e?.response?.body?.error ?? e?.body?.error;
      const errMsg  = e?.response?.body?.message ?? e?.body?.message;
      if (errCode === 'duplicate_open_case' && typeof errMsg === 'string') {
        toast.error(errMsg);
      } else {
        toast.error(`Failed: ${e?.message || e}`);
      }
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  }

  function toggleItem(code: string) {
    const deselecting = selectedItems.has(code);
    setSelectedItems((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
    if (deselecting) {
      setItemQty((q) => {
        const { [code]: _dropped, ...rest } = q;
        return rest;
      });
    } else {
      const found = lookupItems?.find((i) => i.item_code === code);
      setItemQty((q) => ({ ...q, [code]: found?.qty && found.qty > 0 ? found.qty : 1 }));
    }
  }

  return (
    <FormTouchScope onTouch={markTouched}><Panel open onClose={onClose} title="New Service Case"
      subtitle={report ? `From ${report.reported_on}. No case is opened until you press Create Case.` : undefined}
      width={560} centered dirty={formTouched} onAttemptClose={guardedClose}>
      <PanelSection title="Sales Order">
        {reportSo ? <div className="font-mono text-[13px] font-semibold text-ink">{reportSo}</div> : <div className="relative flex gap-2">
          <input
            ref={soInputRef}
            value={docNo}
            onChange={(e) => {
              setDocNo(e.target.value);
              if (pickedDocNo && e.target.value.trim() !== pickedDocNo) {
                setPickedDocNo(null);
                setCustomerInfo(null);
              }
            }}
            onKeyDown={(e) => e.key === "Enter" && lookup()}
            placeholder="SO #, reference, or customer name…"
            className="flex-1 rounded-md border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-primary"
          />
          <Button variant="secondary" icon={<Search size={14} />} onClick={lookup} disabled={lookingUp}>
            {lookingUp ? "…" : "Lookup"}
          </Button>
        </div>}
        {dropdownRect && createPortal(
          <div
            style={anchoredPanelStyle(dropdownRect)}
            className="overflow-auto rounded-md border border-border bg-surface shadow-lg"
          >
            {soSuggestions.map((s) => (
              <button
                key={s.doc_no}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); pickSuggestion(s); }}
                className="flex w-full flex-col gap-0.5 border-b border-border/60 px-3 py-2 text-left text-[12px] last:border-b-0 hover:bg-accent-soft/20"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-ink">{s.doc_no}</span>
                  {s.company_code && s.company_code !== "HOUZS" && (
                    <span className="rounded bg-bg px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted">{s.company_code}</span>
                  )}
                  {s.ref && <span className="rounded bg-bg px-1.5 py-0.5 font-mono text-[10px] text-ink-muted">ref: {s.ref}</span>}
                  {(s.case_count ?? 0) > 0 && (
                    <span className="rounded bg-amber-100 dark:bg-amber-900/40 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                      {s.case_count} case{(s.case_count ?? 0) > 1 ? "s" : ""}
                    </span>
                  )}
                  {s.doc_date && <span className="ml-auto text-[10px] text-ink-muted">{s.doc_date}</span>}
                </div>
                {(s.debtor_name || s.phone) && (
                  <div className="text-[11px] text-ink-secondary">
                    {s.debtor_name ?? ""}
                    {s.debtor_name && s.phone ? " · " : ""}
                    {formatPhone(s.phone)}
                  </div>
                )}
              </button>
            ))}
          </div>,
          document.body
        )}
        {(searchingSO || customerInfo) && (
          <div className="mt-1.5 text-[11px] text-ink-muted">
            {searchingSO && pickedDocNo !== docNo.trim() ? (
              "Searching…"
            ) : customerInfo ? (
              <>
                Customer: <span className="text-ink">{customerInfo.name ?? "—"}</span>
                {customerInfo.phone ? <> · {formatPhone(customerInfo.phone)}</> : null}
              </>
            ) : null}
          </div>
        )}
        {!searchingSO &&
          !customerInfo &&
          pickedDocNo !== docNo.trim() &&
          soSuggestions.length === 0 &&
          docNo.trim().length >= 2 && (
            <PullFromAutoCount
              query={docNo}
              onPulled={async (d) => {
                try {
                  const r = await api.get<{
                    results: {
                      doc_no: string;
                      ref: string | null;
                      debtor_name: string | null;
                      phone: string | null;
                      doc_date: string | null;
                      sales_agent: string | null;
                    }[];
                  }>(`/api/assr/search-so?q=${encodeURIComponent(d)}`);
                  const hit =
                    r.results.find((x) => x.doc_no.toUpperCase() === d.toUpperCase()) ??
                    r.results[0];
                  if (hit) pickSuggestion(hit);
                  else setDocNo(d);
                } catch {
                  setDocNo(d);
                }
              }}
            />
          )}
        {existingCases &&
          existingCases.cases.length > 0 &&
          docNo.trim().toLowerCase() === existingCases.docNo.toLowerCase() && (
            <div className="mt-2 rounded-md border border-amber-500/60 bg-amber-50/60 px-3 py-2.5 dark:bg-amber-500/10">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-800 dark:text-amber-300">
                <AlertCircle size={13} />
                This order already has {existingCases.cases.length} service case
                {existingCases.cases.length > 1 ? "s" : ""}
              </div>
              <div className="mt-1.5 space-y-1">
                {existingCases.cases.map((ec) => (
                  <button
                    key={ec.id}
                    type="button"
                    onClick={() => window.open(`/assr/${ec.id}`, "_blank", "noopener")}
                    className="flex w-full flex-col gap-0.5 rounded-md border border-border bg-surface px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-accent-soft/20"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-ink">{ec.assr_no}</span>
                      <StatusDot variant={stageVariant(ec.stage ?? "")} label={caseStageLabel(ec.stage ?? "")} />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ink-secondary">
                      <span>{formatDate(ec.complained_date || ec.created_at)}</span>
                      {ec.created_by_name && <span className="text-ink-muted">by {ec.created_by_name}</span>}
                      {ec.complaint_issue && (
                        <span className="truncate text-ink-muted" title={ec.complaint_issue}>
                          {ec.complaint_issue.length > 70 ? `${ec.complaint_issue.slice(0, 70)}…` : ec.complaint_issue}
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              <div className="mt-1.5 text-[10.5px] text-ink-muted">
                Open the existing case and add to it instead of creating a duplicate — only continue if this is a genuinely new issue.
              </div>
            </div>
          )}
      </PanelSection>

      {reportSo && lookupItems === null && (
        <PanelSection title="Items">
          {lookingUp
            ? <div className="text-[12px] text-ink-muted">Loading the items…</div>
            : <Button variant="secondary" onClick={lookup}>Load the items again</Button>}
        </PanelSection>
      )}

      {lookupItems !== null && (
        <PanelSection title={`Items (${lookupItems.length})`}>
          {lookupItems.length === 0 ? (
            <div className="text-[12px] text-ink-muted">
              No PO items found for this SO. You can still create the case — enter item details manually.
            </div>
          ) : (
            <div className="space-y-1.5">
              {report && selectedItems.size === 0 && (
                <div className="text-[12px] text-ink-muted">Tick the item with the problem.</div>
              )}
              {lookupItems.map((item) => (
                <label
                  key={item.item_code}
                  className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-accent-soft/20"
                >
                  <input
                    type="checkbox"
                    checked={selectedItems.has(item.item_code)}
                    onChange={() => toggleItem(item.item_code)}
                    className="accent-accent"
                  />
                  <span className="font-mono text-[11px] font-medium">{item.item_code}</span>
                  {item.item_description && (
                    <span
                      className="flex-1 truncate text-ink-secondary"
                      title={item.item_description}
                    >
                      {item.item_description}
                    </span>
                  )}
                  {selectedItems.has(item.item_code) ? (
                    <span
                      className="ml-auto flex flex-none items-center gap-1"
                      onClick={(e) => e.preventDefault()}
                    >
                      <span className="text-[10px] uppercase tracking-brand text-ink-muted">Qty</span>
                      <NumberInput
                        sign="unsigned"
                        decimal={false}
                        value={itemQty[item.item_code] ?? (item.qty && item.qty > 0 ? item.qty : 1)}
                        onClick={(e) => e.stopPropagation()}
                        onValueChange={(n) => {
                          setItemQty((q) => ({ ...q, [item.item_code]: n != null && n > 0 ? n : 1 }));
                        }}
                        className="w-14 rounded-md border border-border bg-bg px-2 py-1 text-right text-[12px] outline-none focus:border-primary"
                      />
                    </span>
                  ) : (
                    item.qty != null && item.qty > 0 && (
                      <span className="ml-auto text-[11px] text-ink-muted">&times;{item.qty}</span>
                    )
                  )}
                </label>
              ))}
            </div>
          )}

          {lookupItems.length === 0 && (
            <div className="mt-2">
              <input
                placeholder="Item code (manual)"
                className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-primary"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.target as HTMLInputElement).value.trim()) {
                    const code = (e.target as HTMLInputElement).value.trim();
                    setSelectedItems(new Set([...selectedItems, code]));
                    setLookupItems([...lookupItems, { item_code: code, item_description: null }]);
                    (e.target as HTMLInputElement).value = "";
                  }
                }}
              />
            </div>
          )}
        </PanelSection>
      )}

      <PanelSection title="Issue Description">
        <textarea
          value={issue}
          onChange={(e) => setIssue(e.target.value)}
          rows={4}
          placeholder="Describe the issue…"
          className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm outline-none focus:border-primary"
        />
        <div className="mt-3">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
            Issue Category *
          </div>
          <select
            value={issueCategory}
            onChange={(e) => {
              const v = e.target.value;
              setIssueCategory(v);
              if (v !== OTHER_SENTINEL) setCustomCategory("");
            }}
            className="w-full appearance-none rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          >
            <option value="">— select —</option>
            {issueCatOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value={OTHER_SENTINEL}>Other…</option>
          </select>
          {issueCategory === OTHER_SENTINEL && (
            <input
              value={customCategory}
              onChange={(e) => setCustomCategory(e.target.value)}
              placeholder="e.g. transport damage"
              className="mt-1.5 w-full rounded-md border border-border bg-bg px-3 py-2 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
          )}
        </div>
      </PanelSection>

      <PanelSection title="Customer & Assignment">
        <div className="space-y-3">
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
              Ref No.
            </div>
            <input
              value={refNo}
              onChange={(e) => setRefNo(e.target.value)}
              placeholder="Customer reference (e.g. HC14032)"
              className="w-full rounded-md border border-border bg-bg px-3 py-2 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
              Customer Email
            </div>
            <input
              type="email"
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              placeholder="customer@example.com"
              className="w-full rounded-md border border-border bg-bg px-3 py-2 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div>
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
              Product Category
            </div>
            <CategoryChips
              options={productCategoryOptions}
              value={serviceCategories}
              onChange={setServiceCategories}
            />
          </div>
        </div>
      </PanelSection>

      {report && report.photo_count > 0 && (
        <PanelSection title="Photos from the driver">
          <PodPhotoAlbum paths={reportPhotoPaths(report)} fileStem={`delivery-report-${report.reported_on}`} title={report.reported_on} />
          <div className="mt-1.5 text-[10px] text-ink-muted">These are kept on the case.</div>
        </PanelSection>
      )}

      <PanelSection title={`Defect Photos / Videos (${files.length}/${MAX_FILES})`}>
        <div
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) {
              e.preventDefault();
              if (!dragActive) setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            addFiles(e.dataTransfer.files);
          }}
          className={cn(
            "rounded-md border border-dashed p-2 transition-colors",
            dragActive ? "border-accent bg-accent-soft/30" : "border-border bg-bg/30"
          )}
        >
          {files.length > 0 && (
            <div className="mb-2 grid grid-cols-3 gap-2">
              {files.map((f, i) => (
                <FilePreview key={i} file={f} onRemove={() => removeFile(i)} />
              ))}
            </div>
          )}
          <label className={cn(
            "inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink hover:border-accent/40",
            files.length >= MAX_FILES && "pointer-events-none opacity-50"
          )}>
            <Upload size={12} />
            Add Photos / Videos
            <input
              type="file"
              accept="image/*,video/mp4,video/quicktime,video/webm,.pdf"
              multiple
              className="hidden"
              onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }}
              disabled={files.length >= MAX_FILES}
            />
          </label>
          <div className="mt-1.5 text-[10px] text-ink-muted">
            JPG / PNG / WEBP / MP4 / PDF · 5MB each · up to {MAX_FILES} files · drag, drop, or paste
          </div>
        </div>
      </PanelSection>

      <div className="border-t border-border px-5 py-4">
        {/* Issue Category is REQUIRED (owner ruling 2026-07-19, matches mobile
            #842): block Create until a category resolves — the disabled gate
            below mirrors submit()'s resolve logic, so "Other…" also requires
            the custom label. FE gate; server still accepts a null category. */}
        {stillNeeded.length > 0 && <div role="status" className="mb-2 text-xs text-red-700 dark:text-red-300">Still needed: {stillNeeded.join(", ")}</div>}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={guardedClose} disabled={submitting}>Cancel</Button>
          <Button
            variant="primary"
            onClick={submit}
            disabled={submitting || stillNeeded.length > 0}
          >
            {uploadProgress
              ? `Uploading ${uploadProgress.done}/${uploadProgress.total}…`
              : submitting
              ? "Creating…"
              : "Create Case"}
          </Button>
        </div>
      </div>
    </Panel></FormTouchScope>
  );
}


function DetailContent({
  id,
  onUpdated,
  toast,
}: {
  id: number;
  onUpdated: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const dialog = useDialog();
  const navigate = useNavigate();
  const cameFrom = useWorkspaceOpener();
  const detail = useQuery<AssrDetail>("/api/assr/:",
    () => api.get(`/api/assr/${id}`),
    [id]
  );

  const activeStages = useMemo(
    () => getActiveStages(detail.data?.case?.resolution_method, detail.data?.case?.stage ?? "pending_review"),
    [detail.data?.case?.resolution_method, detail.data?.case?.stage],
  );

  useEffect(() => {
    const s = detail.data?.case?.stage;
    if (!s) return;
    if (stageSetByHookRef.current === s) return;
    stageSetByHookRef.current = s;
    setOpenStage(s);
  }, [detail.data?.case?.stage]);

  const openedRef = useRef<number | null>(null);
  useEffect(() => {
    const c = detail.data?.case;
    if (!c || c.stage !== "pending_review") return;
    if (openedRef.current === c.id) return;
    openedRef.current = c.id;
    (async () => {
      try {
        const res = await api.post<{ advanced: boolean }>(`/api/assr/${c.id}/mark-opened`);
        if (res.advanced) {
          detail.reload();
          onUpdated();
        }
      } catch {
        // silent-write-ok: this also fires for callers WITHOUT the permission,
      // where a 403 is the expected answer and nothing on screen depends on it.
      }
    })();
  }, [detail.data]);
  const { people, names: peopleNames } = usePeopleNames("assr");
  type LookupOpt = { slug: string; name: string };
  const issueCategoriesQ = useQuery<{ data: LookupOpt[] }>("/api/assr/lookups/issue-categories",
    () => api.get("/api/assr/lookups/issue-categories"),
    [],
    LOOKUP_CACHE,
  );
  const resolutionMethodsQ = useQuery<{ data: LookupOpt[] }>("/api/assr/lookups/resolution-methods",
    () => api.get("/api/assr/lookups/resolution-methods"),
    [],
    LOOKUP_CACHE,
  );
  const detailProductCategoriesQ = useQuery<{ data: LookupOpt[] }>(ASSR_PRODUCT_CATEGORIES_ENDPOINT,
    () => api.get(ASSR_PRODUCT_CATEGORIES_ENDPOINT),
    [],
    LOOKUP_CACHE,
  );
  const detailProductCategoryOptions =
    detailProductCategoriesQ.data?.data.map((r) => r.name) ?? [];
  const prioritiesQ = useQuery<{ data: LookupOpt[] }>("/api/assr/lookups/priorities",
    () => api.get("/api/assr/lookups/priorities"),
    [],
    LOOKUP_CACHE,
  );
  const ncrCategoriesQ = useQuery<{ data: LookupOpt[] }>("/api/assr/lookups/ncr-categories",
    () => api.get("/api/assr/lookups/ncr-categories"),
    [],
    LOOKUP_CACHE,
  );
  const issueOptions = (issueCategoriesQ.data?.data ?? []).map((r) => r.name);
  const resolutionOptions = (resolutionMethodsQ.data?.data ?? []).map((r) => r.slug);
  const priorityOptions = (prioritiesQ.data?.data ?? []).map((r) => r.slug);
  const priorityMap = useMemo(() => {
    const m: Record<string, string> = {};
    for (const p of prioritiesQ.data?.data ?? []) m[p.slug] = p.name;
    return m;
  }, [prioritiesQ.data]);
  const ncrOptions = (ncrCategoriesQ.data?.data ?? []).map((r) => r.slug);
  const [note, setNote] = useState("");
  const [noteFormOpen, setNoteFormOpen] = useState(false);
  const [isPostingNote, setIsPostingNote] = useState(false);
  const [custEditing, setCustEditing] = useState(false);
  const [noteCategory, setNoteCategory] = useState<AssrNoteAudience>("service");
  const [transitioning, setTransitioning] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showClosePrompt, setShowClosePrompt] = useState(false);
  const [showVoidPrompt, setShowVoidPrompt] = useState(false);
  const [openStage, setOpenStage] = useState<AssrStage | null>(null);
  const stageSetByHookRef = useRef<AssrStage | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddLogistics, setShowAddLogistics] = useState(false);
  type LookupItem = { item_code: string; item_description: string | null; qty?: number };
  const [lookupItems, setLookupItems] = useState<LookupItem[] | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [pickedCodes, setPickedCodes] = useState<Set<string>>(new Set());
  const [manualCode, setManualCode] = useState("");
  const [manualDesc, setManualDesc] = useState("");

  const c = detail.data?.case;
  const items = detail.data?.items ?? [];
  const attachments = detail.data?.attachments ?? [];
  const activity = detail.data?.activity ?? [];
  const logistics = detail.data?.logistics ?? [];
  const supplierReturns = detail.data?.supplier_returns ?? [];
  const relatedPOs = detail.data?.related_pos ?? [];

  async function patch(body: Record<string, any>) {
    await api.patch(`/api/assr/${id}`, body);
    detail.reload();
    onUpdated();
  }

  async function transition(stage: AssrStage) {
    setTransitioning(true);
    try {
      await api.post(`/api/assr/${id}/transition`, { stage });
      detail.reload();
      onUpdated();
    } catch (e: any) {
      toast.error(e?.message || "Transition failed");
    } finally {
      setTransitioning(false);
    }
  }

  useStageAutoAdvance({ c, logistics, transition, dialog });

  async function addNote() {
    if (!note.trim() || isPostingNote) return;
    setIsPostingNote(true);
    try {
      await api.post(`/api/assr/${id}/notes`, {
        note: note.trim(),
        category: noteCategory,
      });
      setNote("");
      setNoteFormOpen(false);
      detail.reload();
    } catch (error: unknown) {
      toast.error(`Note not posted: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsPostingNote(false);
    }
  }

  useStrayFileDropGuard();
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || hoveredUploadZones.size > 0) return;
      if (clipboardFiles(e).length === 0) return;
      toast.info("To paste files, hover over an upload area first (Photos card or a stage's upload slot).");
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function uploadFiles(files: File[], category: string) {
    const accepted = acceptedUploadFiles(files, toast);
    if (accepted.length === 0) return;
    setUploading(true);
    try {
      for (const f of accepted) await uploadAssrAttachment(id, f, category);
      toast.success(accepted.length > 1 ? `${accepted.length} files uploaded` : "File uploaded");
    } catch (err: any) {
      toast.error(`Upload failed: ${err?.message || err}`);
    } finally {
      setUploading(false);
      detail.reload();
    }
  }

  async function openAddItem() {
    setShowAddItem(true);
    setPickedCodes(new Set());
    if (!c?.doc_no) return;
    if (lookupItems !== null) return;
    setLookupLoading(true);
    try {
      const res = await api.get<{ items: LookupItem[] }>(
        `/api/assr/lookup-items/${encodeURIComponent(c.doc_no)}`,
      );
      setLookupItems(res.items);
    } catch (e: any) {
      toast.error(`Lookup failed: ${e?.message || e}`);
      setLookupItems([]);
    } finally {
      setLookupLoading(false);
    }
  }

  async function reloadLookup() {
    if (!c?.doc_no) return;
    setLookupLoading(true);
    setLookupItems(null);
    try {
      const res = await api.get<{ items: LookupItem[] }>(
        `/api/assr/lookup-items/${encodeURIComponent(c.doc_no)}`,
      );
      setLookupItems(res.items);
    } catch (e: any) {
      toast.error(`Lookup failed: ${e?.message || e}`);
      setLookupItems([]);
    } finally {
      setLookupLoading(false);
    }
  }

  function closeAddItem() {
    setShowAddItem(false);
    setPickedCodes(new Set());
    setManualCode("");
    setManualDesc("");
  }

  async function addPickedItems() {
    const fromLookup = (lookupItems ?? [])
      .filter((it) => pickedCodes.has(it.item_code))
      .map((it) => ({
        item_code: it.item_code,
        item_description: it.item_description,
        qty: it.qty && it.qty > 0 ? it.qty : 1,
      }));
    const manualEntry = manualCode.trim()
      ? [{
          item_code: manualCode.trim(),
          item_description: manualDesc.trim() || null,
          qty: 1,
        }]
      : [];
    const payload = [...fromLookup, ...manualEntry];
    if (payload.length === 0) return;
    try {
      await api.post(`/api/assr/${id}/items`, { items: payload });
      closeAddItem();
      detail.reload();
    } catch (e: any) {
      toast.error(`Failed: ${e?.message || e}`);
    }
  }

  async function removeItem(itemId: number) {
    try {
      await api.del(`/api/assr/${id}/items/${itemId}`);
      detail.reload();
    } catch (e: any) {
      toast.error(`Failed: ${e?.message || e}`);
    }
  }

  function handleCloseClick() {
    setShowClosePrompt(true);
  }

  const userOptions = people.map((u) => ({ id: u.id, name: u.name }));
  const assignedItems: UserOptionItem[] = (
    [
      [c?.assigned_to, c?.assigned_to_name],
      [c?.assigned_to_2, c?.assigned_to_2_name],
    ] as const
  ).flatMap(([userId, stored]) => {
    if (userId == null) return [];
    const person = people.find((u) => u.id === userId);
    return [{ id: userId, name: person?.name ?? stored ?? null, department_name: person?.department_name }];
  });

  return (
    <DetailLayout
      breadcrumbs={[
        { label: "Service Cases", to: "/assr" },
        { label: c?.assr_no || "Loading…" },
      ]}
      eyebrow="Service Case"
      stickyTitle
      title={c?.assr_no || "Loading…"}
      titleClassName="font-serif text-[26px] font-semibold leading-none tracking-tight text-ink sm:text-[28px] lg:text-[32px]"
      description={
        c ? (
          <span className="text-[13.5px] text-ink-secondary">
            Customer <b className="font-semibold text-ink">{c.customer_name || "—"}</b>
            {/* Sub-status implies its stage (Nick 2026-07-23: supplier
                pending return 应该出现在 stage) — show it when present. */}
            {" · "}Stage <b className="font-semibold text-accent">{caseSubStatus(c)?.label ?? caseStageLabel(c.stage)}</b>
            {c.doc_no ? <> {" · "}<span className="font-mono text-[12.5px] text-ink-secondary">{c.doc_no}</span></> : null}
            {c.ref_no ? <> {" · "}Ref <span className="font-mono text-[12.5px]">{c.ref_no}</span></> : null}
            {c.opened_from ? <> {" · "}Opened from {c.opened_from}</> : null}
          </span>
        ) : undefined
      }
      backTo="/assr"
      cameFrom={cameFrom ? { label: cameFrom.label, back: () => navigate(returnToWorkspaceOpener() ?? "/assr") } : null}
      loading={detail.loading && !c}
      error={detail.error}
      actions={
        c ? (
          <>
            <PrintMenu
              caseId={id}
              assrNo={c.assr_no}
              customer={c.customer_name}
              refNo={c.ref_no}
              stage={c.stage}
              resolutionMethod={c.resolution_method}
              companyCode={c.company_code}
              toast={toast}
            />
            <PortalLinksMenu
              id={id}
              assrNo={c.assr_no}
              existingToken={detail.data?.portal_token ?? null}
              toast={toast}
              onGenerated={() => detail.reload()}
            />
            {c.archived_at ? (
              <HeaderButton
                variant="ghost"
                onClick={async () => {
                  try {
                    await api.post(`/api/assr/${id}/unarchive`);
                    toast.success("Case restored");
                    detail.reload();
                    onUpdated();
                  } catch (e: any) {
                    toast.error(e?.message || "Something went wrong. Please try again.");
                  }
                }}
              >
                Restore
              </HeaderButton>
            ) : (
              <HeaderButton
                variant="ghost"
                onClick={async () => {
                  if (!(await dialog.confirm("Archive this case? It will be hidden from the default list but kept on record."))) return;
                  try {
                    await api.post(`/api/assr/${id}/archive`);
                    toast.success("Case archived");
                    detail.reload();
                    onUpdated();
                  } catch (e: any) {
                    toast.error(e?.message || "Something went wrong. Please try again.");
                  }
                }}
              >
                Archive
              </HeaderButton>
            )}
            {c.stage !== "completed" && !c.archived_at && (
              <HeaderButton
                variant="primary"
                onClick={handleCloseClick}
                disabled={transitioning}
              >
                {transitioning ? "…" : "Close Case"}
                <ChevronRight size={12} />
              </HeaderButton>
            )}
            <ReopenCaseControl caseId={id} stage={c.stage} canWrite={!c.archived_at} onReopened={() => { detail.reload(); onUpdated(); }} onError={(m) => toast.error(m)} />
          </>
        ) : undefined
      }
    >
      {false && <div className="hidden"></div>}
      {detail.loading && <div className="p-6 text-sm text-ink-muted">Loading...</div>}
      {detail.error && !detail.loading && (
        <div className="m-5 rounded-md border border-err/40 bg-err/5 p-4 text-sm">
          <div className="font-semibold text-err">Failed to load case</div>
          <div className="mt-1 text-[12px] text-ink-secondary break-words">{detail.error}</div>
          <div className="mt-2 text-[11px] text-ink-muted">
            If this part was added recently, ask IT to finish setting it up.
          </div>
        </div>
      )}
      {c && (
        <>
          {showClosePrompt && (
            <ClosePrompt
              onConfirm={async (rating, notes) => {
                if (rating) await patch({ satisfaction_rating: rating, satisfaction_notes: notes || null });
                await transition("completed");
                setShowClosePrompt(false);
              }}
              onCancel={() => setShowClosePrompt(false)}
              transitioning={transitioning}
            />
          )}

          {showVoidPrompt && (
            <VoidPrompt
              onConfirm={async (reason) => {
                await patch({ void_reason: reason || null });
                await transition("voided");
                setShowVoidPrompt(false);
              }}
              onCancel={() => setShowVoidPrompt(false)}
              transitioning={transitioning}
            />
          )}

          {c.archived_at && (
            <div className="border-b border-border bg-ink-muted/5 px-5 py-2 text-[11px] text-ink-muted">
              <span className="font-semibold uppercase tracking-wider text-ink-secondary">Archived</span>
              {" · "}
              {formatDateTime(c.archived_at)} — read-only. Use Restore to reactivate.
            </div>
          )}

          <div className="mb-3 space-y-3">
            <WorkflowCard
              currentStage={c.stage}
              stages={activeStages}
              transitioning={transitioning}
              onChange={(s) => (s === "voided" ? setShowVoidPrompt(true) : transition(s))}
              disabled={!!c.archived_at}
              subStatus={caseSubStatus(c)}
              onSubChange={(k) => { patch({ sub_status: k }).catch((e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't switch sub-status")); }}
              voidReason={c.void_reason ?? null}
            />
            <StatusSummaryBar
              c={c}
              stages={activeStages}
              priorityMap={priorityMap}
              subStatus={caseSubStatus(c)}
            />
          </div>
          <DetailGrid>
            <DetailMain>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <PanelSection title="Issue" icon={<AlertCircle size={13} />}>
            <InlineEdit
              label="Complaint"
              textarea
              value={c.complaint_issue}
              onSave={(v) => patch({ complaint_issue: v })}
              placeholder="What the customer reported"
            />
            <IssueCategoryField
              value={c.issue_category}
              onSave={(v) => patch({ issue_category: v })}
              dialog={dialog}
              categories={
                issueOptions.length ? issueOptions : [...ASSR_ISSUE_CATEGORIES]
              }
            />
            <InlineEdit
              label="Priority"
              value={c.priority}
              options={priorityOptions.length ? priorityOptions : [...PRIORITY_OPTIONS]}
              onSave={(v) => patch({ priority: v })}
            />
            <div className="border-t border-border-subtle/50 pt-2.5">
              <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                Photos / Videos ({attachments.length})
              </div>
            <UploadDropZone
              disabled={uploading}
              onFiles={(files) => uploadFiles(files, c.stage === "completed" ? "completion" : "evidence")}
            >
            {attachments.length > 0 && (() => {
              const groupOf = (cat: string): { key: string; label: string; order: number } => {
                if (cat === "complaint" || cat === "evidence")
                  return { key: "issue", label: "Issue photos", order: 0 };
                if (cat === "inspection_report" || cat === "receipt_evidence")
                  return { key: "qc", label: "QC result", order: 1 };
                if (cat === "completion" || cat === "delivery_pod" || cat === "sign_off" || cat === "signature")
                  return { key: "done", label: "Completion & sign-off", order: 2 };
                return { key: "other", label: "Other documents", order: 3 };
              };
              const groups = new Map<string, { label: string; order: number; items: Array<{ att: any; index: number }> }>();
              attachments.forEach((att: any, index: number) => {
                const g = groupOf(String(att.category || ""));
                if (!groups.has(g.key)) groups.set(g.key, { label: g.label, order: g.order, items: [] });
                groups.get(g.key)!.items.push({ att, index });
              });
              return [...groups.values()]
                .sort((x, y) => x.order - y.order)
                .map((g) => (
                  <div key={g.label} className="mb-2">
                    <div className="mb-1 text-[9.5px] font-semibold uppercase tracking-wide text-ink-muted/80">
                      {g.label} ({g.items.length})
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {g.items.map(({ att, index }) => (
                        <AttachmentThumb
                          key={att.id}
                          att={att}
                          onClick={() => {
                            const t = att.content_type || "";
                            if (t.startsWith("image/") || t.startsWith("video/")) {
                              setLightboxIndex(index);
                            }
                          }}
                          onVisibilityChange={async (visible) => {
                            try {
                              await api.patch(`/api/assr/attachments/${att.id}/visibility`, { visible_to_customer: visible });
                              toast.success(visible ? "Now visible to customer" : "Hidden from customer");
                              detail.reload();
                            } catch (e: any) {
                              toast.error(e?.message || "Something went wrong. Please try again.");
                            }
                          }}
                          onArchive={c.archived_at ? undefined : async () => {
                            if (!await dialog.confirm("Archive this attachment? It'll be hidden everywhere.")) return;
                            try {
                              await api.post(`/api/assr/attachments/${att.id}/archive`);
                              toast.success("Archived");
                              detail.reload();
                            } catch (e: any) {
                              toast.error(e?.message || "Something went wrong. Please try again.");
                            }
                          }}
                        />
                      ))}
                    </div>
                  </div>
                ));
            })()}
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink hover:border-accent/40">
              <Upload size={12} />
              {uploading ? "Uploading..." : "Upload"}
              <input
                type="file"
                accept="image/*,video/mp4,video/quicktime,video/webm,.pdf"
                multiple
                className="hidden"
                onChange={(e) => {
                  uploadFiles(Array.from(e.target.files ?? []), c.stage === "completed" ? "completion" : "evidence");
                  e.target.value = "";
                }}
                disabled={uploading}
              />
            </label>
            <div className="mt-1.5 text-[10px] text-ink-muted">
              Drag &amp; drop or paste (Ctrl+V) supported
            </div>
            </UploadDropZone>
            </div>
          </PanelSection>

          <PanelSection title="Product Info" icon={<Package size={13} />}>
            {items.length === 0 ? (
              <div className="text-[12px] text-ink-muted">No items</div>
            ) : (
              <div className="space-y-1">
                {items.map((item) => (
                  <div key={item.id} className="rounded border border-border px-3 py-1.5 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-medium">{item.item_code}</span>
                      <span
                        className="flex-1 truncate text-ink-secondary"
                        title={item.item_description || undefined}
                      >
                        {item.item_description || ""}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <span className="mr-0.5 text-[8.5px] font-semibold uppercase tracking-wide text-ink-muted">Set</span>
                        <ItemQtyStepper
                          caseId={id}
                          item={item}
                          disabled={c.stage === "completed" || !!c.archived_at}
                          onSaved={() => detail.reload()}
                          toast={toast}
                        />
                      </div>
                      <div className="flex items-center gap-0.5">
                        <span className="mr-0.5 text-[8.5px] font-semibold uppercase tracking-wide text-ink-muted">Ctn</span>
                        <ItemCartonStepper
                          caseId={id}
                          item={item}
                          disabled={c.stage === "completed" || !!c.archived_at}
                          onSaved={() => detail.reload()}
                          toast={toast}
                        />
                      </div>
                      {c.stage !== "completed" && (
                        <button
                          onClick={() => removeItem(item.id)}
                          className="rounded p-0.5 text-ink-muted hover:text-err"
                          title="Remove item"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                    <ItemRemarkInput
                      caseId={id}
                      item={item}
                      field="remark"
                      label="Customer"
                      placeholder="Customer remark — prints on the customer copy"
                      disabled={c.stage === "completed" || !!c.archived_at}
                      onSaved={() => detail.reload()}
                      toast={toast}
                    />
                    {supplierReturns.length === 0 && (
                      <ItemRemarkInput
                        caseId={id}
                        item={item}
                        field="supplier_remark"
                        label="Supplier"
                        placeholder="Supplier remark — prints on the supplier copy"
                        disabled={c.stage === "completed" || !!c.archived_at}
                        onSaved={() => detail.reload()}
                        toast={toast}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            {supplierReturns.length > 0 && items.length > 0 && !c.archived_at && (
              <div className="mt-1.5 text-[10.5px] leading-snug text-ink-muted">{ANOTHER_RETURN_HINT}</div>
            )}
            {c.stage !== "completed" && !showAddItem && (
              <button
                onClick={openAddItem}
                className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
              >
                <Plus size={12} /> Add Item
              </button>
            )}
            <div className="mt-1 space-y-2.5 border-t border-border-subtle/50 pt-2.5">
              <div>
                <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                  Product Category
                </div>
                <CategoryChips
                  options={detailProductCategoryOptions}
                  value={
                    detail.data?.service_categories ?? splitCategories(c.service_category)
                  }
                  onChange={(next) => patch({ service_category: next })}
                />
              </div>
            </div>
            {showAddItem && (() => {
              const existingCodes = new Set(items.map((it: any) => it.item_code));
              const available = (lookupItems ?? []).filter(
                (it) => !existingCodes.has(it.item_code),
              );
              const canAdd = pickedCodes.size > 0 || manualCode.trim().length > 0;
              return (
                <div className="mt-2 space-y-2 rounded border border-border bg-bg/60 p-3">
                  <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                    <span>
                      Items from SO{" "}
                      <span className="font-mono normal-case text-ink">
                        {c.doc_no || "(none)"}
                      </span>
                    </span>
                    <button
                      onClick={reloadLookup}
                      disabled={lookupLoading || !c.doc_no}
                      title="Refetch items from the SO"
                      className="inline-flex items-center gap-1 rounded p-1 text-ink-muted hover:text-accent disabled:opacity-40"
                    >
                      <RefreshCw size={11} className={cn(lookupLoading && "animate-spin")} />
                    </button>
                  </div>
                  {lookupLoading && lookupItems === null && (
                    <div className="text-[12px] text-ink-muted">Loading SO items…</div>
                  )}
                  {!lookupLoading && lookupItems !== null && available.length === 0 && (
                    <div className="text-[11.5px] text-ink-muted">
                      {(lookupItems?.length ?? 0) === 0
                        ? "No items found on this SO. Use the manual entry below."
                        : "All SO items are already on this case. Use the manual entry below to add anything else."}
                    </div>
                  )}
                  {available.length > 0 && (
                    <div className="space-y-1.5">
                      {available.map((item) => {
                        const checked = pickedCodes.has(item.item_code);
                        return (
                          <label
                            key={item.item_code}
                            className="flex cursor-pointer items-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-sm hover:bg-accent-soft/20"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                const next = new Set(pickedCodes);
                                if (next.has(item.item_code)) next.delete(item.item_code);
                                else next.add(item.item_code);
                                setPickedCodes(next);
                              }}
                              className="accent-accent"
                            />
                            <span className="font-mono text-[11px] font-medium">
                              {item.item_code}
                            </span>
                            {item.item_description && (
                              <span
                                className="flex-1 truncate text-ink-secondary"
                                title={item.item_description}
                              >
                                {item.item_description}
                              </span>
                            )}
                            {item.qty != null && item.qty > 0 && (
                              <span className="ml-auto text-[11px] text-ink-muted">
                                &times;{item.qty}
                              </span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}
                  <div className="rounded border border-dashed border-border bg-surface/40 p-2">
                    <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                      Or add manually (not on SO)
                    </div>
                    <div className="space-y-1.5">
                      <input
                        value={manualCode}
                        onChange={(e) => setManualCode(e.target.value)}
                        placeholder="Item code"
                        className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                      />
                      <input
                        value={manualDesc}
                        onChange={(e) => setManualDesc(e.target.value)}
                        placeholder="Description (optional)"
                        className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={addPickedItems}
                      disabled={!canAdd}
                      className="rounded-md bg-accent px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                    >
                      Add
                      {pickedCodes.size > 0 && ` (${pickedCodes.size})`}
                      {manualCode.trim() && pickedCodes.size === 0 && " (1)"}
                      {manualCode.trim() && pickedCodes.size > 0 && " + 1"}
                    </button>
                    <button
                      onClick={closeAddItem}
                      className="rounded-md border border-border px-3 py-1.5 text-[11px] text-ink-secondary"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              );
            })()}
            <div className="mt-2 border-t border-border-subtle pt-2">
              <AssrOrderPoLine row={c} />
              <AssrExchangePoPanel caseRow={c} />
              <InlineEdit
                label="PO No"
                value={c.po_no}
                onSave={(v) => patch({ po_no: v })}
              />
              {!c.po_no && c.creditor_code && c.stage !== "completed" && (
                <button
                  onClick={async () => {
                    try {
                      const res = await api.post<{ po_no: string }>(`/api/assr/${id}/generate-po`);
                      toast.success(`Generated ${res.po_no}`);
                      detail.reload();
                      onUpdated();
                    } catch (e: any) {
                      toast.error(e?.message || "Failed to generate PO");
                    }
                  }}
                  className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                >
                  <Plus size={12} /> Auto-generate PO number
                </button>
              )}
            </div>
          </PanelSection>

          </div>

          <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-stone">
            <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3">
              <div className="text-[13.5px] font-bold tracking-tight text-ink">Stage actions</div>
              <span className="font-mono text-[10px] text-ink-muted">click any stage to expand</span>
            </div>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="pending_review"
              title="Review"
              summary={
                c.stage === "pending_review"
                  ? "Case received & logged — awaiting Service Admin"
                  : `Case received & logged · ${
                      (detail.data?.activity ?? []).find(
                        (a: any) => a.action === "created",
                      )?.source_channel === "customer_portal"
                        ? "Customer Portal"
                        : "Service Admin"
                    } · ${formatDate(c.complained_date)}`
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              <div className="rounded-md border border-border-subtle bg-surface px-3 py-2.5 text-[12px] text-ink-secondary">
                Case created {formatDate(c.complained_date)}
                {c.created_by_name ? ` by ${c.created_by_name}` : ""}.
                Service Admin advances the case to <b>Under Verification</b>
                {" "}on first open (or use the Workflow "Change to" dropdown above).
              </div>
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="pending_solution"
              title="Solution"
              summary={
                c.resolution_method
                  ? `Selected: ${resolutionLabel(c.resolution_method)}${c.creditor_name ? ` · ${c.creditor_name}` : ""}`
                  : "Set resolution method to route the case"
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              <PanelSection title="Resolution" icon={<ClipboardCheck size={13} />}>
            <InlineEdit
              label="Resolution Method"
              value={c.resolution_method}
              options={resolutionOptions.length ? resolutionOptions : [...RESOLUTION_OPTIONS]}
              /* The one place the slug used to leak to the operator: the
                 summary above, the status card and the printed document all
                 say "Supplier Service" while this dropdown said
                 "supplier_repair" (owner 2026-08-12). Same map, one wording. */
              optionLabel={resolutionLabel}
              onSave={(v) => patch({ resolution_method: v })}
            />
            {(() => {
              const route = resolutionRoute(c.resolution_method);
              const chipCls =
                route === "supplier"
                  ? "bg-accent-soft/60 text-accent"
                  : route === "internal"
                  ? "bg-synced/15 text-synced"
                  : "bg-bg text-ink-muted";
              const chipLabel =
                route === "supplier" ? "Supplier" : route === "internal" ? "Internal" : "Route TBD";
              const consequence =
                route === "supplier"
                  ? "Supplier flow: assign a supplier · adds Supplier Pickup + Item Ready"
                  : route === "internal"
                  ? "Internal handling: own team, no supplier needed"
                  : "Select a method — it determines the supplier vs internal path";
              return (
                <div className="-mt-1 flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-bg/40 px-3 py-2">
                  <span
                    className={cn(
                      "rounded px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-wider",
                      chipCls,
                    )}
                  >
                    {chipLabel}
                  </span>
                  <span className="text-[11.5px] leading-snug text-ink-secondary">
                    {consequence}
                  </span>
                </div>
              );
            })()}
            {/* Creditor — auto-derived from the item's PO, else its SO
                supplier (HC-0130), or hand-picked / registered when
                neither has one. Manual picks are shielded
                from auto re-resolution (creditor_source='manual'). */}
            <SupplierField c={c} id={id} detail={detail} toast={toast} onUpdated={onUpdated} />
            <InlineEdit
              label="Supplier status update"
              textarea
              value={c.action_remark}
              onSave={(v) => patch({ action_remark: v })}
            />
            {(c.items_ready_at || attachments.some((a: any) => a?.category === "ready_doc")) && (
              <MilestoneAttachmentSlot
                caseId={id}
                category="ready_doc"
                label="Supplier Work Completion"
                emptyLabel="No completion doc yet."
                uploadLabel="Upload completion doc"
                attachments={attachments}
                archived={!!c.archived_at}
                detail={detail}
                dialog={dialog}
                toast={toast}
              />
            )}
          </PanelSection>
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="under_verification"
              title="Verification"
              summary={
                c.verification_outcome === "accepted"
                  ? "Office confirms the reported issue is valid"
                  : c.verification_outcome === "rejected"
                  ? "Rejected — not our issue"
                  : c.verification_outcome === "needs_more_info"
                  ? "Awaiting more info from the customer"
                  : "Awaiting QC issue inspection"
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              <VerificationCard
                c={c}
                patch={patch}
                transition={transition}
                dialog={dialog}
                caseId={id}
                attachments={attachments}
                archived={!!c.archived_at}
                detail={detail}
                toast={toast}
                hideHeader
              />
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="pending_supplier_pickup"
              title="Pickup / Return"
              summary={
                c.supplier_pickup_at
                  ? `Supplier collected ${formatDate(c.supplier_pickup_at)}`
                  : "Awaiting supplier handover"
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              <div className="space-y-3">
                <PickupTrackingFields c={c} patch={patch} />
                {/* 返厂 (owner 2026-09-21). Every factory trip is a row; ops
                    adds as many as needed (a real case has been back 4 times).
                    The latest row is the current trip, and the case's
                    supplier_pickup_at / items_ready_at columns mirror it for the
                    delivery board + HC sheet. Adding a return on a completed
                    case reopens it onto the supplier stage. */}
                <SupplierReturnsList
                  returns={supplierReturns}
                  canWrite={!c.archived_at}
                  caseId={id}
                  onChanged={() => { detail.reload(); onUpdated(); }}
                  onError={(m) => toast.error(m)}
                  formatDate={formatDate}
                  confirm={dialog.confirm}
                />
                <CaseSection title="4. Handover Documents" badge={null} icon={null} action={null} isCollapsible={false}>
                  <InlineEdit
                    label="Goods Returned Note"
                    textarea
                    value={c.goods_returned_note}
                    onSave={(v) => patch({ goods_returned_note: v })}
                    placeholder="What's leaving with the supplier (contents, condition, expected fix)"
                  />
                  {(c.supplier_pickup_at || attachments.some((a: any) => a?.category === "pickup_form")) && (
                    <MilestoneAttachmentSlot
                      caseId={id}
                      category="pickup_form"
                      label="Pickup Form / Consignment Note"
                      emptyLabel="No pickup form yet."
                      uploadLabel="Upload pickup form"
                      attachments={attachments}
                      archived={!!c.archived_at}
                      detail={detail}
                      dialog={dialog}
                      toast={toast}
                    />
                  )}
                </CaseSection>
              </div>
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="pending_item_ready"
              title="Pending Item Ready"
              summary={itemReadySummary(c.inspection_result)}
              badge={<QcStageChipView value={c.inspection_result} />}
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              <ItemReadyFields
                c={c}
                caseId={id}
                trips={supplierReturns}
                returnDos={detail.data?.return_dos ?? []}
                canWrite={!c.archived_at}
                patch={patch}
                onChanged={() => { detail.reload(); onUpdated(); }}
                onError={(m) => toast.error(m)}
                confirm={dialog.confirm}
                renderDoAttachment={(doId) => <MilestoneAttachmentSlot caseId={id} category={returnDoAttachmentCategory(doId)}
                  label="DO Attachment" uploadLabel="Upload DO file" attachments={attachments} compact
                  archived={!!c.archived_at} detail={detail} dialog={dialog} toast={toast} />}
                inspectionReport={<MilestoneAttachmentSlot caseId={id} category="inspection_report" label="QC Inspection Report"
                  uploadLabel="Upload Photo / Video" attachments={attachments} gallery
                  archived={!!c.archived_at} detail={detail} dialog={dialog} toast={toast} />}
              />
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="pending_delivery_service"
              title="Delivery"
              summary={
                logistics.length
                  ? `${logistics.length} logistics ${logistics.length === 1 ? "trip" : "trips"}`
                  : "Schedule delivery / on-site service"
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              {/* Delivery-by own-team gate -> ServiceCaseDeliveryBy.tsx (owner 2026-09-17). */}
              <DeliveryByCard c={c} patch={patch} />
              <CollapsibleBlock title="Reference & Logistics">
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
              {([
                ["SO", c.doc_no, true],
                ["DO", c.delivery_order || c.do_numbers, true],
                ["DO date", formatDate(c.do_date), false],
                ["PO", c.po_no, true],
                ["Location", c.location, false],
                ["Category", c.service_category, false],
              ] as const).map(([label, val, mono]) => (
                <div key={label}>
                  <div className="text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">{label}</div>
                  <div className={cn("text-[12.5px] text-ink", mono && "font-mono text-[11.5px]")}>{val || "—"}</div>
                </div>
              ))}
            </div>

          {(c.stage === "pending_supplier_pickup" || c.stage === "pending_item_ready" || c.stage === "pending_delivery_service" || c.stage === "completed" || logistics.length > 0) && (
            <PanelSection title={`Logistics (${logistics.length})`}>
              {logistics.map((l) => (
                <LogisticsRow
                  key={l.id}
                  l={l}
                  caseId={id}
                  archived={!!c.archived_at}
                  users={userOptions}
                  attachments={attachments}
                  detail={detail}
                  dialog={dialog}
                  toast={toast}
                />
              ))}
              {c.stage !== "completed" && !showAddLogistics && (
                <button
                  onClick={() => setShowAddLogistics(true)}
                  className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-accent hover:underline"
                >
                  <Plus size={12} /> Schedule Pickup / Delivery
                </button>
              )}
              {showAddLogistics && (
                <LogisticsForm
                  assrId={id}
                  users={userOptions}
                  onCreated={() => { setShowAddLogistics(false); detail.reload(); }}
                  onCancel={() => setShowAddLogistics(false)}
                  toast={toast}
                />
              )}
            </PanelSection>
          )}

          {relatedPOs.length > 0 && (
            <PanelSection title={`Related POs (${relatedPOs.length})`}>
              <div className="space-y-1">
                {relatedPOs.map((po) => (
                  <div key={po.id} className="flex items-start gap-2 rounded border border-border px-3 py-2 text-sm">
                    <Package size={12} className="mt-0.5 shrink-0 text-ink-muted" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] font-medium">{po.doc_no}</span>
                        {po.doc_date && (
                          <span className="text-[10px] text-ink-muted">{formatDate(po.doc_date)}</span>
                        )}
                      </div>
                      <div
                        className="truncate text-[11px] text-ink-secondary"
                        title={`${po.item_code}${po.item_description ? ` — ${po.item_description}` : ""}`}
                      >
                        {po.item_code} {po.item_description ? `— ${po.item_description}` : ""}
                      </div>
                      {po.creditor_name && (
                        <div className="text-[10px] text-ink-muted">{po.creditor_name}</div>
                      )}
                      {po.supplier_date1 && (
                        <div className="text-[10px] text-ink-muted">
                          Supplier date: {formatDate(po.supplier_date1)}
                        </div>
                      )}
                    </div>
                    {po.remaining_qty != null && (
                      <span className="shrink-0 text-[10px] text-ink-muted">
                        Rem: {po.remaining_qty}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </PanelSection>
          )}
              </CollapsibleBlock>
            </StageRow>

            <StageRow
              c={c}
              priorityMap={priorityMap}
              stageId="completed"
              title="Completed"
              summary={
                c.stage === "completed"
                  ? c.satisfaction_rating
                    ? `Closed · ${c.satisfaction_rating}/5 CSAT`
                    : "Closed"
                  : "Not closed yet"
              }
              currentStage={c.stage}
              stages={activeStages}
              openStage={openStage}
              setOpenStage={setOpenStage}
            >
              {c.stage === "completed" ? (
                <div className="rounded-md border border-synced/30 bg-synced/5 px-3 py-2.5 text-[12px] text-ink-secondary">
                  Case closed on{" "}
                  <b>{formatDate(c.closed_at || c.completion_date)}</b>.
                  {c.satisfaction_rating != null && (
                    <>
                      {" "}Customer CSAT: <b>{c.satisfaction_rating} / 5</b>.
                    </>
                  )}
                  {c.satisfaction_notes && (
                    <>
                      {" "}"{c.satisfaction_notes}"
                    </>
                  )}
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-border bg-surface px-3 py-2.5 text-[12px] text-ink-muted">
                  Case not closed yet. Use the "Close Case" button
                  in the top-right of the page once delivery is done.
                </div>
              )}
            </StageRow>

          </div>

            </DetailMain>

            <DetailAside>
          <PanelSection
            title="Customer"
            icon={<User size={13} />}
            action={
              <button
                type="button"
                onClick={() => setCustEditing((e) => !e)}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors",
                  custEditing
                    ? "border-primary bg-primary text-white"
                    : "border-border bg-surface text-ink-secondary hover:border-primary/40 hover:text-primary"
                )}
              >
                {custEditing ? "Done" : "Edit"}
              </button>
            }
          >
            {custEditing ? (
            <>
              <InlineEdit
                label="Customer"
                value={c.customer_name}
                onSave={(v) => patch({ customer_name: v })}
                placeholder="Customer name"
              />
              <InlineEdit
                label="Agent"
                value={c.sales_agent}
                onSave={async (v) => {
                  // Salesperson stays editable, but changing it reassigns sales
                  // attribution AND row visibility (the original rep loses the
                  // case unless re-added). Confirm first (owner 2026-09-09); to
                  // keep the rep and just let others in, use the Access section.
                  if (
                    !(await dialog.confirm(
                      "Change the Salesperson? This reassigns sales attribution and case visibility — the original rep loses access unless re-added. To keep the rep and just give other people access, cancel and use the Access section instead.",
                    ))
                  ) {
                    throw new Error("Salesperson unchanged");
                  }
                  await patch({ sales_agent: v });
                }}
                placeholder="Sales rep"
              />
              <div className="grid grid-cols-2 gap-2">
                <SoNoSearchEdit value={c.doc_no} onSave={(v) => patch({ doc_no: v })} />
                <InlineEdit
                  label="Ref No."
                  value={c.ref_no}
                  onSave={(v) => patch({ ref_no: v })}
                  placeholder="e.g. DLPG 0285"
                />
              </div>
              <CasePhoneEdit value={c.phone ?? null} onSave={(v) => patch({ phone: v })} />
              <CaseAddressFields c={c as unknown as Record<string, unknown>} onSave={patch} classes={CASE_ADDRESS_DESKTOP} />
              <InlineEdit
                label="Location"
                value={c.location}
                onSave={(v) => patch({ location: v })}
                placeholder="State / outlet"
              />
              <InlineEdit
                label="Email"
                value={c.customer_email}
                onSave={(v) => patch({ customer_email: v })}
                placeholder="customer@example.com"
              />
              <FieldRow label="Created">
                {formatDate(c.complained_date)}
                {c.created_by_name ? ` · by ${c.created_by_name}` : ""}
              </FieldRow>
            </>
            ) : (
            <>
              <div className="flex items-center gap-3">
                <span className="flex h-[42px] w-[42px] shrink-0 select-none items-center justify-center rounded-[11px] bg-primary-soft text-[15px] font-bold text-primary-ink">
                  {(c.customer_name || "?")
                  .split(/\s+/)
                  .map((w: string) => w[0])
                  .filter(Boolean)
                  .slice(0, 2)
                  .join("")
                  .toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[16px] font-bold leading-tight text-ink">
                    {c.customer_name || "—"}
                  </div>
                  <div className="mt-0.5 text-[12px] text-ink-muted">
                    Agent · <b className="font-semibold text-ink-secondary">{c.sales_agent || "—"}</b>
                  </div>
                </div>
              </div>
              <CaseDocChips c={c} />
              <div className="flex items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
                <div className="min-w-0">
                  <div className="font-mono text-[9px] font-semibold uppercase tracking-wider text-ink-muted">Phone</div>
                  <div className="mt-1 font-mono text-[13.5px] font-semibold text-ink">{formatPhone(c.phone) || "—"}</div>
                </div>
                {c.phone && (
                  <a
                    href={`tel:${String(c.phone).replace(/[^+\d]/g, "")}`}
                    className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-md bg-primary-soft text-primary-ink transition-colors hover:bg-primary hover:text-white"
                    title="Call customer"
                    aria-label="Call customer"
                  >
                    <Phone size={14} />
                  </a>
                )}
              </div>
              <div className="border-t border-border-subtle pt-2.5">
                <div className="font-mono text-[9px] font-semibold uppercase tracking-wider text-ink-muted">Customer address</div>
                <div className="mt-1 text-[13px] font-medium leading-relaxed text-ink">
                  {formatCaseAddress(c) || "—"}
                </div>
                {c.location && (
                  <span className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-primary-soft px-2.5 py-1 text-[11.5px] font-semibold text-primary-ink">
                    <MapPin size={11} />
                    {c.location}
                  </span>
                )}
              </div>
              {(c.customer_email || c.complained_date || c.created_by_name) && (
                <div className="space-y-1 border-t border-border-subtle pt-2">
                  {c.customer_email && <FieldRow label="Email">{c.customer_email}</FieldRow>}
                  <FieldRow label="Created">
                    {formatDate(c.complained_date)}
                    {c.created_by_name ? ` · by ${c.created_by_name}` : ""}
                  </FieldRow>
                </div>
              )}
            </>
            )}
          </PanelSection>

          <CaseDeliveryInfo c={c} />

          <PanelSection title="Assigned to" icon={<UserPlus size={13} />}>
            <UserMultiSelect
              value={[c.assigned_to, c.assigned_to_2].filter((n): n is number => n != null)}
              selectedItems={assignedItems}
              filterOption={(u) => /operation/i.test(u.department_name || "")}
              onChange={(ids) =>
                patch({ assigned_to: ids[0] ?? null, assigned_to_2: ids[1] ?? null })
              }
              max={2}
              placeholder="Unassigned — search to assign"
            />
            {c.assigned_to == null && (
              <div className="mt-1.5 rounded-md border border-dashed border-amber-500/60 bg-amber-50/60 px-2 py-1 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                Needs an assignee
              </div>
            )}
          </PanelSection>

          <CaseAccessSection
            caseId={id}
            access={detail.data?.access ?? []}
            onChanged={() => {
              detail.reload();
              onUpdated();
            }}
          />

          {(() => {
            const closed = c.stage === "completed";
            const breached = !closed && c.is_breached === 1;
            const hasSla = c.deadline_at != null;
            const h = c.hours_to_deadline ?? 0;
            const absH = Math.abs(h);
            const days = Math.floor(absH / 24);
            const hours = Math.round(absH - days * 24);
            const value = closed
              ? "Closed"
              : !hasSla
              ? "No SLA set"
              : `${days > 0 ? `${days}d ` : ""}${hours}h`;
            const label = closed
              ? ""
              : !hasSla
              ? ""
              : breached
              ? "Overdue by"
              : "Time left";
            const slaHours = c.sla_hours ?? 168;
            const fillPct = closed
              ? 0
              : breached
              ? 100
              : hasSla
              ? Math.min(100, Math.max(0, 100 - (h / slaHours) * 100))
              : 0;
            return (
              <div
                className={cn(
                  "mb-3 rounded-lg border px-5 py-4 shadow-stone",
                  breached ? "border-err/40 bg-err/5" : "border-border bg-surface",
                )}
              >
                <div className="mb-3 flex items-center justify-between">
                  <div
                    className={cn(
                      "flex items-center gap-1.5 text-[13px] font-bold",
                      breached ? "text-err" : "text-ink",
                    )}
                  >
                    <Clock size={13} /> SLA
                  </div>
                  {breached && (
                    <span className="rounded bg-err px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-white">
                      Overdue
                    </span>
                  )}
                  {closed && (
                    <span className="rounded bg-synced/15 px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-synced">
                      Closed
                    </span>
                  )}
                </div>
                <div className="flex items-baseline justify-between">
                  <span
                    className={cn(
                      "text-[12px]",
                      breached ? "text-err/80" : "text-ink-secondary",
                    )}
                  >
                    {label || "SLA"}
                  </span>
                  <span
                    className={cn(
                      "font-mono text-[20px] font-semibold leading-none",
                      breached ? "text-err" : closed ? "text-synced" : "text-ink",
                    )}
                  >
                    {value}
                  </span>
                </div>
                {hasSla && !closed && (
                  <>
                    <div
                      className={cn(
                        "mt-2.5 h-2 overflow-hidden rounded-full",
                        breached ? "bg-err/15" : "bg-border",
                      )}
                    >
                      <div
                        className={cn(
                          "h-full rounded-full transition-all",
                          breached ? "bg-err" : "bg-synced",
                        )}
                        style={{ width: `${fillPct}%` }}
                      />
                    </div>
                    <div
                      className={cn(
                        "mt-2 text-[11px]",
                        breached ? "text-err/70" : "text-ink-muted",
                      )}
                    >
                      Due {formatDate(c.deadline_at)} ·{" "}
                      <span className="capitalize">{c.priority}</span> tier
                    </div>
                  </>
                )}
              </div>
            );
          })()}

          <CaseTimeline
            activity={activity}
            salesAgent={c.sales_agent || null}
            userNames={peopleNames}
            canEdit={!c.archived_at}
            onAddUpdate={() => setNoteFormOpen((isOpen) => !isOpen)}
            onArchive={async (activityId) => {
              if (!(await dialog.confirm("Archive this entry?"))) return;
              try {
                await api.post(`/api/assr/activity/${activityId}/archive`);
                toast.success("Archived");
                detail.reload();
              } catch (e: any) {
                toast.error(e?.message || "Something went wrong. Please try again.");
              }
            }}
            composer={
              noteFormOpen && !c.archived_at && (
                <div className="mb-3 rounded-md border border-accent/30 bg-accent-soft/15 p-2">
                  <div className="mb-2 flex items-center gap-2">
                    <select
                      value={noteCategory}
                      onChange={(e) => setNoteCategory(e.target.value as AssrNoteAudience)}
                      className="rounded-md border border-border bg-surface px-2 py-1.5 text-[11px] font-semibold outline-none focus:border-primary"
                      title="Where this note is visible"
                    >
                      {ASSR_NOTE_AUDIENCES.map((a) => (
                        <option key={a.value} value={a.value}>{a.label}</option>
                      ))}
                    </select>
                    <span className="text-[10px] text-ink-muted">
                      {assrNoteIsCustomerVisible(noteCategory)
                        ? "The customer will see this note on the portal."
                        : "Internal only — hidden from the customer."}
                    </span>
                  </div>
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) addNote();
                    }}
                    placeholder={
                      assrNoteIsCustomerVisible(noteCategory)
                        ? "Write a note for the customer…"
                        : "Internal note…"
                    }
                    rows={2}
                    className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-[12px] outline-none focus:border-primary"
                  />
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      onClick={() => {
                        setNote("");
                        setNoteFormOpen(false);
                      }}
                      className="rounded-md border border-border bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink-secondary hover:text-ink"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={addNote}
                      disabled={!note.trim() || isPostingNote}
                      className="ml-auto rounded-md bg-accent px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-white disabled:opacity-50"
                    >
                      {isPostingNote ? "Posting…" : "Post note"}
                    </button>
                  </div>
                </div>
              )
            }
          />

          {c.stage === "completed" && (
            <PanelSection title="Customer Satisfaction">
              {c.satisfaction_rating ? (
                <>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star
                        key={n}
                        size={16}
                        className={n <= c.satisfaction_rating! ? "fill-amber-400 text-amber-400" : "text-ink-muted"}
                      />
                    ))}
                    <span className="ml-2 text-sm font-semibold">{c.satisfaction_rating}/5</span>
                  </div>
                  {c.satisfaction_notes && (
                    <div className="mt-2 text-[12px] text-ink-secondary">{c.satisfaction_notes}</div>
                  )}
                </>
              ) : (
                <div className="text-[12px] text-ink-muted">No rating yet. Send the customer a survey link:</div>
              )}
              <SurveyLinkButton id={id} toast={toast} />
            </PanelSection>
          )}
            </DetailAside>
          </DetailGrid>
        </>
      )}

      {lightboxIndex !== null && attachments[lightboxIndex] && (
        <StaffLightbox
          attachments={attachments as any[]}
          index={lightboxIndex}
          onChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </DetailLayout>
  );
}

/**
 * Page wrapper — mounted at /assr/:id. Reads the URL, hands the inner
 * content the case id and a no-op `onUpdated` (the page owns its own
 * queries).
 */
export function ServiceCaseDetail() {
  const { id: idStr } = useParams<{ id: string }>();
  const id = idStr ? parseInt(idStr, 10) : NaN;
  const toast = useToast();

  if (isNaN(id)) return <Navigate to="/assr" replace />;

  return <DetailContent id={id} onUpdated={() => {}} toast={toast} />;
}


type CustomerHistoryRow = {
  id: number;
  assr_no: string;
  doc_no: string;
  stage: AssrStage;
  status: string | null;
  priority: string | null;
  complaint_issue: string | null;
  complained_date: string | null;
  created_at: string | null;
  item_code: string | null;
  resolution_method: string | null;
};


const OTHER_SENTINEL = "__other__";


interface StagePredicate {
  next: AssrStage;
  satisfied: boolean;
  label: string;
}

function getStageAdvancePredicate(
  c: AssrCase,
  logistics: any[]
): StagePredicate | null {
  const activeLog = (logistics ?? []).filter((l) => !l.archived_at);
  switch (c.stage) {
    case "pending_review":
      return {
        next: "under_verification",
        satisfied: !!(c.complaint_issue?.trim() && c.issue_category && c.priority),
        label: "Issue card complete",
      };
    case "pending_solution":
      return {
        next: "pending_supplier_pickup",
        satisfied: !!(c.resolution_method && c.po_no && c.action_remark?.trim()),
        label: "Resolution card complete",
      };
    case "pending_supplier_pickup":
      return {
        next: "pending_item_ready",
        satisfied: !!c.items_ready_at,
        label: "Items ready date set",
      };
    case "pending_item_ready":
      return {
        next: "pending_delivery_service",
        satisfied: activeLog.some((l) => l.scheduled_date),
        label: "Delivery scheduled",
      };
    case "pending_delivery_service":
      return {
        next: "completed",
        satisfied: activeLog.some(
          (l) => l.type === "delivery" && l.status === "completed"
        ),
        label: "Delivery completed",
      };
    default:
      return null;
  }
}

function useStageAutoAdvance({
  c,
  logistics,
  transition,
  dialog,
}: {
  c: AssrCase | undefined;
  logistics: any[];
  transition: (stage: AssrStage) => Promise<void>;
  dialog: ReturnType<typeof useDialog>;
}) {
  const lastRef = useRef<{
    caseId: number;
    stage: string;
    satisfied: boolean;
  } | null>(null);

  const key = useMemo(() => {
    if (!c) return "";
    return JSON.stringify({
      id: c.id,
      stage: c.stage,
      complaint: c.complaint_issue ?? "",
      cat: c.issue_category ?? "",
      prio: c.priority ?? "",
      res: c.resolution_method ?? "",
      po: c.po_no ?? "",
      act: c.action_remark ?? "",
      sp: c.supplier_pickup_at ?? "",
      ir: c.items_ready_at ?? "",
      log: (logistics ?? [])
        .filter((l) => !l.archived_at)
        .map(
          (l) =>
            `${l.id}|${l.type}|${l.status}|${l.scheduled_date ?? ""}`
        )
        .join(";"),
    });
  }, [c, logistics]);

  useEffect(() => {
    if (!c) return;
    const p = getStageAdvancePredicate(c, logistics);
    if (!p) {
      lastRef.current = null;
      return;
    }
    const last = lastRef.current;
    const sameCaseAndStage =
      last && last.caseId === c.id && last.stage === c.stage;

    if (!sameCaseAndStage) {
      lastRef.current = {
        caseId: c.id,
        stage: c.stage,
        satisfied: p.satisfied,
      };
      return;
    }

    const wasSatisfied = last!.satisfied;
    lastRef.current = {
      caseId: c.id,
      stage: c.stage,
      satisfied: p.satisfied,
    };

    if (p.satisfied && !wasSatisfied) {
      (async () => {
        const nextName = stageLabel(p.next);
        const ok = await dialog.confirm(
          `${p.label}. Advance the case to ${nextName}?`
        );
        if (ok) {
          await transition(p.next);
        }
      })();
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}




const DETAIL_STAGES: { id: AssrStage; short: string; long: string; desc: string }[] =
  ASSR_STAGES.map((s) => ({ id: s.key as AssrStage, short: s.short, long: s.long, desc: s.desc }));


function getActiveStages(
  method: string | null | undefined,
  currentStage: AssrStage,
): typeof DETAIL_STAGES {
  return DETAIL_STAGES.filter((s) => isStageActive(method, s.id, currentStage));
}

function StageRow({
  stageId,
  title,
  summary,
  badge,
  children,
  currentStage,
  stages,
  openStage,
  setOpenStage,
  c,
  priorityMap,
}: {
  stageId: AssrStage;
  title: string;
  summary: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
  currentStage: AssrStage;
  stages: typeof DETAIL_STAGES;
  openStage: AssrStage | null;
  setOpenStage: (s: AssrStage | null) => void;
  c?: AssrCase;
  priorityMap?: Record<string, string>;
}) {
  const myIdx = stages.findIndex((s) => s.id === stageId);
  if (myIdx < 0) return null;
  const curIdx = stages.findIndex((s) => s.id === currentStage);
  const state: "done" | "current" | "future" =
    myIdx < curIdx ? "done" : myIdx === curIdx ? "current" : "future";
  const open = openStage === stageId;
  const chip = state === "done" ? "Done" : state === "current" ? "Current" : "Pending";

  return (
    <div
      className={cn(
        "border-b border-border-subtle last:border-b-0",
        state === "current" && "bg-primary/5 shadow-[inset_3px_0_0_0_theme(colors.primary.DEFAULT)]",
      )}
    >
      <button
        type="button"
        onClick={() => setOpenStage(open ? null : stageId)}
        className="flex w-full items-center gap-3.5 px-5 py-3.5 text-left hover:bg-bg/40"
      >
        <span
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold",
            state === "done" && "bg-primary text-white",
            state === "current" && "bg-primary text-white",
            state === "future" && "border-[1.5px] border-border bg-surface text-ink-muted",
          )}
        >
          {state === "done" ? "✓" : myIdx + 1}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "text-[13.5px] font-bold",
                state === "current" ? "text-primary" : state === "done" ? "text-ink" : "text-ink-muted",
              )}
            >
              {title}
            </span>
            <span
              className={cn(
                "rounded px-1.5 py-[1px] text-[9px] font-bold uppercase tracking-wider",
                state === "done" && "bg-synced/15 text-synced",
                state === "current" && "bg-primary/15 text-primary",
                state === "future" && "bg-bg text-ink-muted",
              )}
            >
              {chip}
            </span>
            {badge}
            {state === "current" && c && priorityMap && (
              <LeadTimePill c={c} priorityMap={priorityMap} />
            )}
          </div>
          <div className="mt-0.5 truncate text-[11.5px] text-ink-muted">{summary}</div>
        </div>
        <span
          className={cn(
            "shrink-0 text-[12px] text-ink-muted transition-transform",
            open && "rotate-180",
          )}
        >
          ▾
        </span>
      </button>
      {open && (
        <div className="border-t border-border-subtle bg-bg/20 px-3 py-2">
          {children}
        </div>
      )}
    </div>
  );
}

// Resolves the case's stored sub-status (小类) — directly switchable
// via the Workflow card's Sub-status select. Shared table lives in
// vendor/scm/lib/assr/stages so mobile can't drift.
function caseSubStatus(c: any): { key: string; label: string } | null {
  return assrSubStatus(c?.stage, c?.sub_status ?? null);
}

function WorkflowCard({
  currentStage,
  stages,
  transitioning,
  onChange,
  disabled,
  subStatus,
  onSubChange,
  voidReason,
}: {
  currentStage: AssrStage;
  stages: typeof DETAIL_STAGES;
  transitioning: boolean;
  onChange: (s: AssrStage) => void;
  disabled?: boolean;
  subStatus?: { key: string; label: string } | null;
  onSubChange?: (key: string) => void;
  voidReason?: string | null;
}) {
  const isVoided = currentStage === "voided";
  const curIdx = Math.max(0, stages.findIndex((s) => s.id === currentStage));
  const n = stages.length;
  return (
    <div className="rounded-lg border border-border bg-surface px-6 pb-4 pt-5 shadow-stone">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="text-[13px] font-bold tracking-tight text-ink">Workflow</div>
        <div className="flex items-center gap-2.5">
          <span className="font-mono text-[11px] text-ink-muted">
            {isVoided ? "Voided" : `Step ${curIdx + 1} / ${n}`}
          </span>
          {!disabled && (
            <>
              <span className="font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
                Change to
              </span>
              <select
                value={currentStage}
                onChange={(e) => onChange(e.target.value as AssrStage)}
                disabled={transitioning}
                className="h-8 rounded-md border border-border bg-bg px-2.5 text-[12.5px] font-semibold outline-none focus:border-primary disabled:opacity-60"
                title="Move this case to any stage"
              >
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>{s.long}</option>
                ))}
                <option value="voided">{ASSR_STAGE_LABEL.voided}</option>
              </select>
              {onSubChange && ASSR_SUB_STATUSES[currentStage] && (
                <select
                  value={subStatus?.key ?? ASSR_SUB_STATUSES[currentStage][0].key}
                  onChange={(e) => onSubChange(e.target.value)}
                  disabled={transitioning}
                  className="h-8 rounded-md border border-accent/40 bg-accent-soft/20 px-2.5 text-[12.5px] font-semibold text-accent outline-none focus:border-accent disabled:opacity-60"
                  title="Switch the sub-status within this stage"
                >
                  {ASSR_SUB_STATUSES[currentStage].map((o) => (
                    <option key={o.key} value={o.key}>{o.label}</option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>
      </div>
      {isVoided ? (
        <div className="flex items-center gap-3 rounded-lg border border-err/30 bg-err/5 px-4 py-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-err/15 text-[15px] font-bold text-err">
            ✕
          </span>
          <div>
            <div className="text-[13px] font-bold text-err">{ASSR_STAGE_LABEL.voided}</div>
            <div className="text-[11px] text-ink-muted">
              {voidReason
                ? `Reason: ${voidReason}`
                : "Case closed — not valid / not warranty-covered. Pick a stage above to reopen it."}
            </div>
          </div>
        </div>
      ) : (
      <ol className="flex items-start">
        {stages.map((s, i) => {
          const done = i < curIdx;
          const current = i === curIdx;
          const last = i === n - 1;
          return (
            <li key={s.id} className={cn("flex flex-1 items-start", last && "flex-none w-[74px]")}>
              <div className="flex w-[74px] shrink-0 flex-col items-center">
                <span
                  className={cn(
                    "flex h-[30px] w-[30px] items-center justify-center rounded-full text-[13px] font-bold",
                    done && "bg-primary text-white",
                    current && "bg-accent text-white ring-4 ring-accent-soft",
                    !done && !current && "border-[1.5px] border-border bg-surface text-ink-muted",
                  )}
                >
                  {done ? "✓" : i + 1}
                </span>
                <span
                  className={cn(
                    "mt-[9px] text-center font-mono text-[9px] uppercase tracking-brand leading-snug",
                    current ? "font-bold text-accent" : done ? "font-semibold text-ink" : "font-semibold text-ink-muted",
                  )}
                >
                  {s.short}
                </span>
                <span className="mt-0.5 px-0.5 text-center text-[7.5px] leading-tight text-ink-muted/80">
                  {s.desc}
                </span>
                {current && subStatus && (
                  <span className="mt-1 rounded-full bg-accent-soft/60 px-1.5 py-0.5 text-center text-[8.5px] font-semibold uppercase tracking-wide leading-snug text-accent">
                    {subStatus.label}
                  </span>
                )}
              </div>
              {!last && (
                <span
                  className={cn(
                    "mt-[14px] h-0.5 flex-1",
                    i < curIdx ? "bg-primary" : "bg-border",
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>
      )}
    </div>
  );
}

function StatusSummaryBar({
  c,
  stages,
  priorityMap,
  subStatus,
}: {
  c: AssrCase;
  stages: typeof DETAIL_STAGES;
  priorityMap: Record<string, string>;
  subStatus?: { key: string; label: string } | null;
}) {
  const curIdx = Math.max(0, stages.findIndex((s) => s.id === c.stage));
  const n = stages.length;
  const route = resolutionRoute(c.resolution_method);
  const priorityName = priorityMap[c.priority] ?? c.priority;
  const slaHours = c.hours_to_deadline ?? null;
  const slaBreached = c.is_breached === 1;
  const slaSoon = !slaBreached && slaHours != null && slaHours < 24;

  const cells: {
    label: string;
    value: string;
    sub: string;
    valColor: string;
    dotColor: string;
  }[] = [
    {
      label: "Status",
      value: caseStageLabel(c.stage),
      sub:
        c.stage === "voided"
          ? "Closed — not valid"
          : subStatus
            ? `Step ${curIdx + 1} / ${n} · ${subStatus.label}`
            : `Step ${curIdx + 1} / ${n}`,
      valColor: c.stage === "voided" ? "text-err" : "text-ink",
      dotColor: c.stage === "voided" ? "bg-err" : "bg-accent",
    },
    {
      label: "Priority",
      value: priorityName || "—",
      sub: `${priorityName || "Standard"} tier`,
      valColor: "text-ink",
      dotColor: priorityColor(c.priority),
    },
    {
      label: "SLA",
      value: slaBreached
        ? `Overdue ${Math.abs(Math.round((slaHours ?? 0) / 24))}d`
        : slaHours != null
        ? `${slaHours}h left`
        : "—",
      sub: c.deadline_at ? `Due ${formatDate(c.deadline_at)}` : `${priorityName || "Normal"} tier`,
      valColor: slaBreached ? "text-err" : slaSoon ? "text-amber-700 dark:text-amber-300" : "text-ink",
      dotColor: slaBreached ? "bg-err" : slaSoon ? "bg-amber-500" : "bg-synced",
    },
    {
      label: "Resolution",
      value: c.resolution_method ? resolutionLabel(c.resolution_method) : "TBD",
      sub:
        route === "supplier"
          ? "Supplier flow"
          : route === "internal"
          ? "Internal flow"
          : "Set at Solution",
      valColor: c.resolution_method ? "text-ink" : "text-ink-secondary",
      dotColor: route === "supplier" ? "bg-accent" : route === "internal" ? "bg-synced" : "bg-border",
    },
    {
      label: "Lead Time",
      value:
        c.stage_target_days != null
          ? `${c.stage_target_days} day${c.stage_target_days === 1 ? "" : "s"}`
          : "—",
      sub: `${priorityName || "Normal"} tier`,
      valColor: "text-ink",
      dotColor: "bg-synced",
    },
  ];

  return (
    <div className="flex items-stretch overflow-hidden rounded-lg border border-border bg-surface shadow-stone">
      {cells.map((cell, i) => (
        <div key={cell.label} className={cn("flex-1 px-5 py-3.5", i > 0 && "border-l border-border-subtle")}>
          <div className="font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">
            {cell.label}
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className={cn("h-2 w-2 shrink-0 rounded-full", cell.dotColor)} />
            <span className={cn("text-[14px] font-bold leading-tight", cell.valColor)}>
              {cell.value}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-ink-muted">{cell.sub}</div>
        </div>
      ))}
    </div>
  );
}


const INSPECTION_STAGES_OR_LATER: AssrStage[] = [
  "pending_supplier_pickup",
  "pending_item_ready",
  "pending_delivery_service",
  "completed",
];

const INSPECTION_OPTIONS = ["pass", "fail", "na"] as const;

function CollapsibleBlock({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="mb-3 overflow-hidden rounded-lg border border-border bg-surface shadow-stone">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-bg/40"
        aria-expanded={open}
      >
        <span className="flex-1 text-[10.5px] font-bold uppercase tracking-wide text-ink-secondary">
          {title}
        </span>
        <ChevronRight
          size={14}
          className={cn("text-ink-muted transition-transform", open && "rotate-90")}
        />
      </button>
      {open && <div className="space-y-2.5 border-t border-border-subtle px-4 py-3.5">{children}</div>}
    </section>
  );
}

function VerificationCard({
  c,
  patch,
  transition,
  dialog,
  caseId,
  attachments,
  archived,
  detail,
  toast,
  hideHeader,
}: {
  c: AssrCase;
  patch: (body: Record<string, any>) => Promise<void>;
  transition: (stage: AssrStage) => Promise<void>;
  dialog: ReturnType<typeof useDialog>;
  caseId: number;
  attachments: any[];
  archived: boolean;
  detail: ReturnType<typeof useQuery>;
  toast: ReturnType<typeof useToast>;
  hideHeader?: boolean;
}) {
  const [rootDraft, setRootDraft] = useState(c.verified_root_cause ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setRootDraft(c.verified_root_cause ?? "");
  }, [c.verified_root_cause, c.id]);

  const outcome = c.verification_outcome ?? null;
  const rootCause = (c.verified_root_cause ?? "").trim();
  const isUnderVerification = c.stage === "under_verification";

  async function setOutcome(next: string | null) {
    if (next === outcome) return;
    setSaving(true);
    try {
      await patch({ verification_outcome: next });
      if (next === "rejected" && c.stage !== "completed") {
        if (
          await dialog.confirm(
            "Rejected means this isn't our issue. Close the case as Completed?"
          )
        ) {
          await transition("completed");
        }
      } else if (next === "accepted" && isUnderVerification && rootCause) {
        if (
          await dialog.confirm(
            "Mark verified and advance to Pending Solution?"
          )
        ) {
          await transition("pending_solution");
        }
      }
    } finally {
      setSaving(false);
    }
  }

  async function saveRootCause() {
    const next = rootDraft.trim();
    if (next === (c.verified_root_cause ?? "")) return;
    setSaving(true);
    try {
      await patch({ verified_root_cause: next || null });
      if (next && outcome === "accepted" && isUnderVerification) {
        if (
          await dialog.confirm(
            "Mark verified and advance to Pending Solution?"
          )
        ) {
          await transition("pending_solution");
        }
      }
    } finally {
      setSaving(false);
    }
  }

  const inner = (
    <>
      <InspectByToggle
        value={c.inspection_by ?? null}
        isDisabled={archived || saving}
        onPick={(next) => patch({ inspection_by: next })}
      />
      {c.inspection_by === "own" && (
        <>
          <InlineEdit
            label="Inspection Visit Date"
            type="date"
            value={c.inspection_visit_at}
            onSave={(v) => patch({ inspection_visit_at: v || null })}
          />
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-bg/60 px-3 py-2 text-[11.5px] leading-relaxed text-ink-secondary">
            {c.inspection_visit_at ? (
              <>
                <span>
                  On the <b>Delivery Planning</b> board as an unscheduled
                  job — assign a driver / lorry there.
                </span>
                <a
                  href="/scm/delivery-planning"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-primary hover:underline"
                >
                  Open Delivery Planning →
                </a>
              </>
            ) : (
              <span>
                Set the visit date — the case then appears on the
                <b> Delivery Planning</b> board automatically for
                driver / lorry assignment.
              </span>
            )}
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-[13px] font-semibold text-ink">QC Issue Inspection Date</span>
          <div className="min-w-[190px]">
            <InlineEdit
              label="QC Issue Inspection Date"
              isLabelHidden
              type="date"
              value={c.qc_receipt_date}
              onSave={(v) => patch({ qc_receipt_date: v || null })}
            />
          </div>
        </div>
        <div className="hidden h-8 w-px bg-border sm:block" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="text-[13px] font-semibold text-ink">Outcome</span>
          <VerificationOutcomeChips outcome={outcome} isDisabled={saving} onPick={setOutcome} />
        </div>
      </div>

      <CaseSection title="Root Cause" badge={null} icon={<Target size={16} />} action={null} isCollapsible={false}>
        <input
          type="text"
          aria-label="Root cause"
          value={rootDraft}
          onChange={(e) => setRootDraft(e.target.value)}
          onBlur={saveRootCause}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          disabled={saving}
          placeholder={
            outcome === "rejected"
              ? "Why this isn't our issue"
              : outcome === "needs_more_info"
              ? "What's missing from the customer"
              : "Material defect, transit damage, installation, etc."
          }
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
        {outcome === "accepted" && !rootCause && isUnderVerification && (
          <div className="mt-1.5 text-[11px] text-ink-muted">
            Fill the root cause to advance to Pending Solution.
          </div>
        )}
      </CaseSection>
      <VerificationFindingsFields c={c} patch={patch} />

      {c.verified_at && (
        <div className="rounded-md border border-border bg-bg/40 px-3 py-2 text-[11.5px] text-ink-secondary">
          Verified by {c.verified_by_name || `user #${c.verified_by}`} ·{" "}
          {formatDate(c.verified_at)}
        </div>
      )}

      <CaseSection title="QC Issue Inspection Photos / Videos" badge={null} icon={<ImageIcon size={16} />} action={null} isCollapsible={false}>
        <MilestoneAttachmentSlot
          caseId={caseId}
          category="receipt_evidence"
          label="QC Issue Inspection Photos / Videos"
          uploadLabel="Upload photo / video"
          attachments={attachments}
          archived={archived}
          detail={detail}
          dialog={dialog}
          toast={toast}
          compact
        />
      </CaseSection>
    </>
  );
  if (hideHeader) {
    return <div className="space-y-2.5">{inner}</div>;
  }
  return (
    <PanelSection
      icon={<ClipboardCheck size={13} />}
      accent="bg-accent"
      title={
        <>
          QC Issue Inspection{" "}
          <span className="font-normal normal-case tracking-normal text-ink-muted/70">— on receipt</span>
        </>
      }
    >
      {inner}
    </PanelSection>
  );
}



type MilestoneCategory =
  | "sign_off"
  | "inspection_report"
  | "receipt_evidence"
  | "pickup_form"
  | "ready_doc"
  | `return_do_${number}`
  | "delivery_pod";

function MilestoneAttachmentSlot({
  caseId,
  category,
  label,
  emptyLabel,
  uploadLabel,
  attachments,
  archived,
  detail,
  dialog,
  toast,
  compact,
  gallery,
}: {
  caseId: number;
  category: MilestoneCategory;
  label: string;
  emptyLabel?: string;
  uploadLabel?: string;
  attachments: any[];
  archived: boolean;
  detail: ReturnType<typeof useQuery>;
  dialog: ReturnType<typeof useDialog>;
  toast: ReturnType<typeof useToast>;
  compact?: boolean;
  gallery?: boolean;
}) {
  const [uploading, setUploading] = useState(false);
  const [lbIndex, setLbIndex] = useState<number | null>(null);
  const matches = (attachments ?? []).filter(
    (a: any) => a?.category === category
  );

  async function uploadFiles(files: File[]) {
    const accepted = acceptedUploadFiles(files, toast);
    if (accepted.length === 0) return;
    setUploading(true);
    try {
      for (const f of accepted) await uploadAssrAttachment(caseId, f, category);
      toast.success(accepted.length > 1 ? `${accepted.length} files uploaded` : `${label} uploaded`);
    } catch (err: any) {
      toast.error(err?.message || "Upload failed");
    } finally {
      setUploading(false);
      detail.reload();
    }
  }

  return (
    <div>
      <UploadDropZone disabled={uploading || archived} onFiles={uploadFiles}>
        {!compact && (
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
            {label}
          </div>
        )}
        {matches.length > 0 ? (
          <div className={cn("mb-2 grid gap-2", gallery ? "grid-cols-[repeat(auto-fill,minmax(96px,1fr))]" : "grid-cols-3")}>
            {matches.map((att: any, i: number) => (
              <figure key={att.id} className="m-0 min-w-0">
              <AttachmentThumb
                att={att}
                onClick={() => {
                  const t = att.content_type || "";
                  if (t.startsWith("image/") || t.startsWith("video/")) setLbIndex(i);
                }}
                onArchive={archived ? undefined : async () => {
                  if (!await dialog.confirm(`Archive this ${label.toLowerCase()}?`)) return;
                  try {
                    await api.post(`/api/assr/attachments/${att.id}/archive`);
                    toast.success("Archived");
                    detail.reload();
                  } catch (err: any) {
                    toast.error(err?.message || "Something went wrong. Please try again.");
                  }
                }}
              />
              {gallery && <figcaption className="mt-1 truncate text-[11px] text-ink-secondary">{att.file_name}</figcaption>}
              </figure>
            ))}
            {gallery && !archived && <GalleryUploadTile label={uploadLabel || "Upload"} isUploading={uploading} onFiles={uploadFiles} />}
          </div>
        ) : gallery && !archived ? (
          <div className="mb-2 grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2">
            <GalleryUploadTile label={uploadLabel || "Upload"} isUploading={uploading} onFiles={uploadFiles} />
          </div>
        ) : !compact ? (
          <div className="mb-2 rounded-md border border-dashed border-border bg-bg/30 px-3 py-2 text-[11px] text-ink-muted">
            {emptyLabel || `No ${label.toLowerCase()} yet.`}
          </div>
        ) : null}
        {!archived && !gallery && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-[11px] font-semibold text-ink hover:border-accent/40">
            <Upload size={12} />
            {uploading
              ? "Uploading..."
              : matches.length
              ? "Replace / Add"
              : (uploadLabel || `Upload ${label.toLowerCase()}`)}
            <input
              type="file"
              accept="image/*,video/mp4,video/quicktime,video/webm,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                uploadFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
              disabled={uploading}
            />
          </label>
        )}
      </UploadDropZone>
      {lbIndex !== null && matches[lbIndex] && (
        <StaffLightbox
          attachments={matches}
          index={lbIndex}
          onChange={setLbIndex}
          onClose={() => setLbIndex(null)}
        />
      )}
    </div>
  );
}

function SignOffAttachmentSlot(props: {
  caseId: number;
  attachments: any[];
  archived: boolean;
  detail: ReturnType<typeof useQuery>;
  dialog: ReturnType<typeof useDialog>;
  toast: ReturnType<typeof useToast>;
}) {
  return (
    <MilestoneAttachmentSlot
      {...props}
      category="sign_off"
      label="Sign-off Attachment"
      emptyLabel="No sign-off evidence yet."
      uploadLabel="Upload sign-off evidence"
    />
  );
}


function LogisticsRow({
  l,
  caseId,
  archived,
  users,
  attachments,
  detail,
  dialog,
  toast,
}: {
  l: any;
  caseId: number;
  archived: boolean;
  users: { id: number; name: string | null; email?: string }[];
  attachments: any[];
  detail: ReturnType<typeof useQuery>;
  dialog: ReturnType<typeof useDialog>;
  toast: ReturnType<typeof useToast>;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    scheduled_date: l.scheduled_date ?? "",
    scheduled_time_range: l.scheduled_time_range ?? "",
    assigned_to: l.assigned_to ?? "",
    status: l.status ?? "pending",
    notes: l.notes ?? "",
  });

  async function save() {
    setSaving(true);
    try {
      await api.patch(`/api/assr/${caseId}/logistics/${l.id}`, {
        scheduled_date: draft.scheduled_date || null,
        scheduled_time_range: draft.scheduled_time_range || null,
        assigned_to: draft.assigned_to ? Number(draft.assigned_to) : null,
        status: draft.status,
        notes: draft.notes || null,
      });
      toast.success("Logistics updated");
      detail.reload();
      setEditing(false);
    } catch (e: any) {
      toast.error(e?.message || "Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="rounded border border-accent/40 bg-accent-soft/20 px-3 py-2.5 text-sm">
        <div className="mb-2 flex items-center gap-2">
          <TruckIcon size={12} className="text-ink-muted" />
          <span className="font-semibold capitalize">{l.type}</span>
          <span className="ml-auto text-[10px] uppercase tracking-wider text-accent">Editing</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Date</span>
            <DateField
              fullWidth
              value={draft.scheduled_date}
              onChange={(iso) => setDraft((d) => ({ ...d, scheduled_date: iso }))}
              className="h-8 w-full rounded border border-border bg-surface px-2 text-[12px] outline-none focus:border-primary"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Time</span>
            <input
              type="text"
              placeholder="9:00 – 11:00"
              value={draft.scheduled_time_range}
              onChange={(e) => setDraft((d) => ({ ...d, scheduled_time_range: e.target.value }))}
              className="h-8 w-full rounded border border-border bg-surface px-2 text-[12px] outline-none focus:border-primary"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Assigned</span>
            <select
              value={draft.assigned_to}
              onChange={(e) => setDraft((d) => ({ ...d, assigned_to: e.target.value }))}
              className="h-8 w-full rounded border border-border bg-surface px-2 text-[12px] outline-none focus:border-primary"
            >
              <option value="">— Unassigned —</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.name || u.email}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Status</span>
            <select
              value={draft.status}
              onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
              className="h-8 w-full rounded border border-border bg-surface px-2 text-[12px] outline-none focus:border-primary"
            >
              <option value="pending">Pending</option>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
        </div>
        <label className="mt-2 block">
          <span className="mb-1 block text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Remark</span>
          <textarea
            value={draft.notes}
            onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
            rows={2}
            placeholder="e.g. driver needs warehouse code; pickup gate B"
            className="w-full rounded border border-border bg-surface px-2 py-1.5 text-[12px] outline-none focus:border-primary"
          />
        </label>
        <div className="mt-2 flex justify-end gap-2">
          <button
            onClick={() => setEditing(false)}
            disabled={saving}
            className="rounded-md border border-border px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:border-ink-muted disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-md bg-accent px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="group rounded border border-border px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <TruckIcon size={12} className="text-ink-muted" />
        <span className="font-semibold capitalize">{l.type}</span>
        <span className={cn(
          "ml-auto rounded-full px-2 py-0.5 text-[10px] font-semibold",
          l.status === "completed" && "bg-synced/10 text-synced",
          l.status === "scheduled" && "bg-accent/10 text-accent",
          l.status === "pending" && "bg-amber-500/10 text-amber-700 dark:text-amber-300",
          l.status === "cancelled" && "bg-ink-muted/10 text-ink-muted"
        )}>
          {l.status}
        </span>
        {!archived && (
          <>
            <button
              onClick={() => setEditing(true)}
              className="rounded p-1 text-ink-muted opacity-0 transition-opacity hover:text-accent group-hover:opacity-100"
              title="Edit entry"
            >
              <Pencil size={12} />
            </button>
            <button
              onClick={async () => {
                if (!await dialog.confirm("Archive this logistics entry?")) return;
                try {
                  await api.post(`/api/assr/${caseId}/logistics/${l.id}/archive`);
                  toast.success("Archived");
                  detail.reload();
                } catch (e: any) {
                  toast.error(e?.message || "Something went wrong. Please try again.");
                }
              }}
              className="rounded p-1 text-ink-muted opacity-0 transition-opacity hover:text-err group-hover:opacity-100"
              title="Archive entry"
            >
              <Trash2 size={12} />
            </button>
          </>
        )}
      </div>
      {l.scheduled_date && (
        <div className="mt-1 text-[11px] text-ink-secondary">
          {formatDate(l.scheduled_date)} {l.scheduled_time_range || ""}
        </div>
      )}
      {l.assigned_to_name && (
        <div className="text-[11px] text-ink-secondary">Assigned: {l.assigned_to_name}</div>
      )}
      {l.notes && (
        <div className="mt-1 whitespace-pre-wrap text-[11px] text-ink-muted">
          <span className="mr-1 font-semibold uppercase tracking-wider text-ink-secondary">Remark:</span>
          {l.notes}
        </div>
      )}
      {l.type === "delivery" && (
        <div className="mt-2 border-t border-border/60 pt-2">
          <MilestoneAttachmentSlot
            caseId={caseId}
            category="delivery_pod"
            label="Proof of Delivery"
            emptyLabel="No POD uploaded yet."
            uploadLabel="Upload POD"
            attachments={attachments}
            archived={archived}
            detail={detail}
            dialog={dialog}
            toast={toast}
            compact
          />
        </div>
      )}
    </div>
  );
}


const PRINT_VARIANTS = {
  customer: { label: "Customer Copy", hint: "Tracker + QR to portal" },
  supplier: { label: "Supplier Copy", hint: "PO, deadline, acknowledgement" },
  office: { label: "Office Copy", hint: "Full internal view" },
} as const;
type PrintVariant = keyof typeof PRINT_VARIANTS;

const PRINT_ENTITIES = {
  houzs: "Houzs",
  "2990": "2990",
  both: "Both",
} as const;
type PrintEntity = keyof typeof PRINT_ENTITIES;

function PrintMenu({
  caseId,
  assrNo,
  customer,
  refNo,
  stage,
  resolutionMethod,
  companyCode,
  toast,
}: {
  caseId: number;
  assrNo?: string | null;
  customer?: string | null;
  refNo?: string | null;
  stage?: string | null;
  resolutionMethod?: string | null;
  companyCode?: string | null;
  toast: ReturnType<typeof useToast>;
}) {
  const [open, setOpen] = useState(false);
  /* Which copy the operator picked.

     HISTORY, because this went back and forth: the card originally said only
     "Copy: Customer Copy / Contains: …" — it restated the menu choice and told
     you nothing about the case, which is why it read as no preview at all. The
     fix attempted next was embedding the real print page in an iframe; the
     owner rejected that on sight (2026-08-11) — it drags the print page's own
     toolbar into the dialog and clips an A4 page into a narrow modal. What was
     actually wanted is the shape every OTHER document already uses: a compact
     summary card with the facts that identify the document, then the exits.
     So: no iframe, real content. */
  const [variant, setVariant] = useState<PrintVariant | null>(null);
  /* Whose letterhead the copy prints on (owner 2026-08-11). Null = the case's
     own company, which is what the document has always used — the backend
     applies that default, so a print with no choice made is byte-identical to
     before. The picker lives in the dialog rather than the copy menu because
     the menu would otherwise become 3 copies × 3 entities = 9 rows. */
  const [entity, setEntity] = useState<PrintEntity | null>(null);
  const caseEntity: PrintEntity = companyCode === "2990" ? "2990" : "houzs";
  const chosen: PrintEntity = entity ?? caseEntity;
  const bandCompany = defaultBrandingForCompany(
    chosen === "2990" ? "2990" : HOUZS_COMPANY_CODE,
  ).companyName;

  const path = (v: PrintVariant, e: PrintEntity) =>
    `/api/assr-print/${caseId}?variant=${v}&entity=${e}`;

  async function openInTab(v: PrintVariant, e: PrintEntity) {
    try {
      await api.openHtml(path(v, e));
    } catch (e2: any) {
      toast.error(e2?.message || "Failed to open print view");
    }
  }

  const printNow = async (v: PrintVariant, e: PrintEntity) => {
    let html: string;
    try {
      html = await api.getHtml(path(v, e));
    } catch (err: any) {
      toast.error(err?.message || "Failed to load the print view");
      return;
    }
    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    frame.srcdoc = html;
    frame.onload = () => {
      try {
        printFrameAs(frame, frame.contentDocument?.title || "Service document");
      } catch {
      }
    };
    document.body.appendChild(frame);
    window.setTimeout(() => { try { document.body.removeChild(frame); } catch { } }, 60_000);
  };

  const print = usePrintPreview(() => (variant ? printNow(variant, chosen) : undefined));
  const pick = (v: PrintVariant) => {
    setOpen(false);
    setVariant(v);
    setEntity(null);
    print.openPreview();
  };

  useEffect(() => {
    if (!open) return;
    function onDown(ev: MouseEvent) {
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.("[data-print-menu]")) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div className="relative ml-auto" data-print-menu>
      <button
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[10px] font-semibold text-ink hover:border-accent/40"
        title="Open print / PDF view"
      >
        <Printer size={11} /> Print
        <ChevronRight
          size={10}
          className={cn("transition-transform", open ? "rotate-90" : "rotate-90")}
          style={{ transform: open ? "rotate(270deg)" : "rotate(90deg)" }}
        />
      </button>
      {open && (
        <div
          className="absolute right-0 top-full z-30 mt-1 w-48 overflow-hidden rounded-md border border-border bg-surface shadow-stone"
          role="menu"
        >
          {(Object.keys(PRINT_VARIANTS) as PrintVariant[]).map((v) => (
            <PrintMenuItem
              key={v}
              label={PRINT_VARIANTS[v].label}
              hint={PRINT_VARIANTS[v].hint}
              onClick={() => pick(v)}
            />
          ))}
        </div>
      )}
      {variant && (
        <PrintPreviewModal
          open={print.open}
          onClose={print.close}
          docTitle="Service Case"
          docNo={assrNo ?? `Case ${caseId}`}
          companyName={bandCompany}
          rows={[
            { label: "Customer", value: customer || "—" },
            ...(refNo ? [{ label: "Ref No.", value: refNo }] : []),
            { label: "Stage", value: caseStageLabel(stage ?? "") },
            {
              label: "Service",
              value: resolutionMethod ? resolutionLabel(resolutionMethod) : "Not set yet",
            },
            { label: "Copy", value: `${PRINT_VARIANTS[variant].label} · ${PRINT_VARIANTS[variant].hint}` },
            {
              label: "Letterhead",
              value: (
                <span className="inline-flex overflow-hidden rounded-md border border-border align-middle">
                  {(Object.keys(PRINT_ENTITIES) as PrintEntity[]).map((e) => (
                    <button
                      key={e}
                      type="button"
                      onClick={() => setEntity(e)}
                      aria-pressed={chosen === e}
                      className={cn(
                        "px-2.5 py-1 text-[11.5px] font-semibold transition-colors",
                        chosen === e
                          ? "bg-primary text-white"
                          : "bg-surface text-ink-secondary hover:bg-surface-dim"
                      )}
                    >
                      {PRINT_ENTITIES[e]}
                    </button>
                  ))}
                </span>
              ),
            },
          ]}
          onViewPdf={() => openInTab(variant, chosen)}
          viewLabel="View full copy"
          onPrint={print.handlers.onPrint}
        />
      )}
    </div>
  );
}

function PortalLinksMenu({
  id,
  assrNo,
  existingToken,
  onGenerated,
  toast,
}: {
  id: number;
  assrNo: string;
  existingToken: string | null;
  onGenerated: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [open, setOpen] = useState(false);
  const [stopped, setStopped] = useState(0);
  const linkStopped = () => { setStopped((n) => n + 1); onGenerated(); };
  useEffect(() => {
    if (!open) return;
    function onDown(ev: MouseEvent) {
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.("[data-portal-menu]")) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div className="relative" data-portal-menu>
      <button
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[10px] font-semibold text-ink hover:border-accent/40"
        title="Generate a customer, supplier or sales portal link"
      >
        Portal Link
        <ChevronRight
          size={10}
          style={{ transform: open ? "rotate(270deg)" : "rotate(90deg)" }}
        />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-72 rounded-md border border-border bg-surface p-2 shadow-stone">
          <PortalLinkRow
            id={id}
            assrNo={assrNo}
            existingToken={existingToken}
            toast={toast}
            onGenerated={onGenerated}
          />
          {existingToken && <StopPortalLink caseId={id} kind="customer" onStopped={linkStopped} />}
          <SupplierPortalLinkRow key={`supplier-${stopped}`} id={id} toast={toast} />
          <StopPortalLink caseId={id} kind="supplier" onStopped={linkStopped} />
          <SalesPortalLinkRow key={`sales-${stopped}`} id={id} assrNo={assrNo} toast={toast} />
          <StopPortalLink caseId={id} kind="customer" onStopped={linkStopped} />
        </div>
      )}
    </div>
  );
}

function PrintMenuItem({
  label,
  hint,
  onClick,
}: {
  label: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      role="menuitem"
      className="block w-full border-b border-border px-3 py-2 text-left text-[11.5px] last:border-b-0 hover:bg-bg/60"
    >
      <div className="font-semibold text-ink">{label}</div>
      <div className="text-[10.5px] text-ink-muted">{hint}</div>
    </button>
  );
}


function LeadTimePill({
  c,
  priorityMap,
}: {
  c: AssrCase;
  priorityMap: Record<string, string>;
}) {
  if (c.stage === "completed") return null;
  if (c.stage_target_days == null) return null;

  const target = c.stage_target_days;
  let elapsed = 0;
  if (c.stage_entered_at) {
    const iso = c.stage_entered_at.endsWith("Z")
      ? c.stage_entered_at
      : c.stage_entered_at + "Z";
    elapsed = (Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24);
  }
  const pct = target > 0 ? elapsed / target : 0;
  const tone =
    pct >= 1
      ? "bg-err/10 text-err"
      : pct >= 0.5
      ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
      : "bg-synced/10 text-synced";

  const priorityName =
    priorityMap[c.priority] || (c.priority ? c.priority.charAt(0).toUpperCase() + c.priority.slice(1) : "No priority");
  const snapshotIso = c.stage_entered_at
    ? formatDateTime(c.stage_entered_at)
    : null;
  const title = snapshotIso
    ? `Stage target snapshotted on ${snapshotIso}. Changes to the priority's stage targets only affect future stages.`
    : "Stage target from the case's priority. Changes to the priority's stage targets only affect future stages.";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
        tone
      )}
      title={title}
    >
      <Clock size={10} />
      Lead Time: {target.toFixed(1)}d · {priorityName}
    </span>
  );
}

function IssueCategoryField({
  value,
  onSave,
  dialog,
  categories,
}: {
  value: string | null | undefined;
  onSave: (next: string | null) => Promise<void>;
  dialog: ReturnType<typeof useDialog>;
  categories: readonly string[];
}) {
  const isCanonical = !!value && categories.includes(value);
  const showsOther = !!value && !isCanonical;

  async function onChange(next: string) {
    if (next === OTHER_SENTINEL) {
      const custom = await dialog.prompt({
        title: "Other issue category",
        message: "Describe the issue category in a few words.",
        placeholder: "e.g. transport damage",
        defaultValue: showsOther ? value || "" : "",
        required: true,
        confirmLabel: "Save",
      });
      if (!custom) return;
      await onSave(custom);
      return;
    }
    await onSave(next || null);
  }

  return (
    <div>
      <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Issue Category
      </div>
      <select
        value={isCanonical ? (value as string) : showsOther ? OTHER_SENTINEL : ""}
        onChange={(e) => onChange(e.target.value)}
        className="w-full appearance-none rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
      >
        <option value="">— select —</option>
        {categories.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        <option value={OTHER_SENTINEL}>
          Other{showsOther ? ` — ${value}` : "…"}
        </option>
      </select>
      {showsOther && (
        <div className="mt-1 text-[10px] text-ink-muted">
          Custom label.{" "}
          <button
            onClick={() => onChange(OTHER_SENTINEL)}
            className="text-accent hover:underline"
          >
            Edit
          </button>
        </div>
      )}
    </div>
  );
}


interface CostSuggestion {
  customer_amount: number | null;
  po_amount: number | null;
  sources: {
    so: { doc_no: string; unit_price: number; qty: number } | null;
    po: { doc_no: string; unit_price: number; qty: number } | null;
  };
  reason?: string;
}

function CostTrackingPanel({
  c,
  patch,
  toast,
  id,
}: {
  c: AssrCase;
  patch: (body: Record<string, any>) => Promise<void>;
  toast: ReturnType<typeof useToast>;
  id: number;
}) {
  const [suggestion, setSuggestion] = useState<CostSuggestion | null>(null);
  const [fetching, setFetching] = useState(false);
  const [applying, setApplying] = useState(false);

  const customer = c.customer_amount ?? null;
  const supplier = c.po_amount ?? null;
  const margin =
    customer != null && supplier != null ? customer - supplier : null;

  async function fetchSuggestion() {
    setFetching(true);
    try {
      const res = await api.get<CostSuggestion>(
        `/api/assr/${id}/cost-suggestion`
      );
      setSuggestion(res);
    } catch (e: any) {
      toast.error(e?.message || "Lookup failed");
    } finally {
      setFetching(false);
    }
  }

  async function applySuggestion(which: "all" | "customer" | "supplier") {
    if (!suggestion) return;
    const body: Record<string, any> = {};
    if (
      (which === "all" || which === "customer") &&
      suggestion.customer_amount != null
    )
      body.customer_amount = suggestion.customer_amount;
    if ((which === "all" || which === "supplier") && suggestion.po_amount != null)
      body.po_amount = suggestion.po_amount;
    if (Object.keys(body).length === 0) return;
    setApplying(true);
    try {
      await patch(body);
      toast.success("Cost updated");
      setSuggestion(null);
    } catch (e: any) {
      toast.error(e?.message || "Something went wrong. Please try again.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] text-ink-muted">
          <DollarSign size={11} />
          Auto-filled from SO + PO; edit anytime
        </div>
        <button
          onClick={fetchSuggestion}
          disabled={fetching}
          className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft/40 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-accent hover:bg-accent-soft disabled:opacity-50"
        >
          <RefreshCw
            size={10}
            className={fetching ? "animate-spin" : undefined}
          />
          {fetching ? "Looking up…" : "Auto-fill"}
        </button>
      </div>

      {suggestion && (
        <div className="mb-3 rounded-md border border-accent/30 bg-accent-soft/20 p-3">
          {suggestion.reason && (
            <div className="mb-2 text-[11px] text-warning-text">
              {suggestion.reason}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 text-[11px]">
            <div>
              <div className="font-mono text-[9.5px] font-semibold uppercase tracking-wider text-ink-muted">
                Suggested Customer
              </div>
              <div className="font-mono text-[13px] font-bold text-ink">
                {suggestion.customer_amount != null
                  ? formatCurrency(suggestion.customer_amount)
                  : "—"}
              </div>
              {suggestion.sources.so && (
                <div className="text-[10px] text-ink-muted">
                  SO {suggestion.sources.so.doc_no} · qty {suggestion.sources.so.qty} ×{" "}
                  {formatCurrency(suggestion.sources.so.unit_price)}
                </div>
              )}
            </div>
            <div>
              <div className="font-mono text-[9.5px] font-semibold uppercase tracking-wider text-ink-muted">
                Suggested Supplier
              </div>
              <div className="font-mono text-[13px] font-bold text-ink">
                {suggestion.po_amount != null
                  ? formatCurrency(suggestion.po_amount)
                  : "—"}
              </div>
              {suggestion.sources.po && (
                <div className="text-[10px] text-ink-muted">
                  PO {suggestion.sources.po.doc_no} · qty {suggestion.sources.po.qty} ×{" "}
                  {formatCurrency(suggestion.sources.po.unit_price)}
                </div>
              )}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button
              onClick={() => applySuggestion("all")}
              disabled={
                applying ||
                (suggestion.customer_amount == null &&
                  suggestion.po_amount == null)
              }
              className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-white disabled:opacity-50"
            >
              {applying ? "Applying…" : "Apply both"}
            </button>
            {suggestion.customer_amount != null && (
              <button
                onClick={() => applySuggestion("customer")}
                disabled={applying}
                className="inline-flex items-center rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-ink-secondary hover:border-accent/40 hover:text-accent disabled:opacity-50"
              >
                Customer only
              </button>
            )}
            {suggestion.po_amount != null && (
              <button
                onClick={() => applySuggestion("supplier")}
                disabled={applying}
                className="inline-flex items-center rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-ink-secondary hover:border-accent/40 hover:text-accent disabled:opacity-50"
              >
                Supplier only
              </button>
            )}
            <button
              onClick={() => setSuggestion(null)}
              className="ml-auto inline-flex items-center rounded-md px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted hover:text-ink"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <InlineEdit
        label="Customer Amount (revenue)"
        type="number"
        value={c.customer_amount}
        onSave={(v) => patch({ customer_amount: v ? Number(v) : null })}
      />
      <InlineEdit
        label="PO Amount (supplier cost)"
        type="number"
        value={c.po_amount}
        onSave={(v) => patch({ po_amount: v ? Number(v) : null })}
      />
      {margin != null && (
        <div className="mt-1 flex items-baseline justify-between text-[11px]">
          <span className="font-mono text-[10px] uppercase tracking-wider text-ink-muted">
            Gross margin
          </span>
          <span
            className={cn(
              "font-mono text-[12.5px] font-bold",
              margin >= 0 ? "text-synced" : "text-err"
            )}
          >
            {formatCurrency(margin)}
          </span>
        </div>
      )}
      <InlineEdit
        label="Supplier Invoice Ref"
        value={c.supplier_invoice_ref}
        onSave={(v) => patch({ supplier_invoice_ref: v })}
      />
      <InlineEdit
        label="Cost Notes"
        textarea
        value={c.cost_notes}
        onSave={(v) => patch({ cost_notes: v })}
      />
    </div>
  );
}

function CustomerHistory({ id }: { id: number }) {
  const q = useQuery<{ cases: CustomerHistoryRow[] }>("/api/assr/:/customer-history",
    () => api.get(`/api/assr/${id}/customer-history`),
    [id]
  );
  const cases = q.data?.cases ?? [];

  if (q.loading) {
    return (
      <PanelSection title="Customer History" muted>
        <div className="text-[11px] text-ink-muted">Loading…</div>
      </PanelSection>
    );
  }
  if (q.error) return null;
  if (cases.length === 0) {
    return (
      <PanelSection title="Customer History" muted>
        <div className="text-[11px] text-ink-muted">No prior cases for this customer.</div>
      </PanelSection>
    );
  }

  return (
    <PanelSection title={`Customer History (${cases.length})`} muted>
      <div className="space-y-1.5">
        {cases.map((p) => (
          <div
            key={p.id}
            className="rounded-md border border-border bg-surface px-3 py-2 text-[11px]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono font-semibold">{p.assr_no}</span>
              <StatusDot variant={stageVariant(p.stage)} label={stageLabel(p.stage)} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ink-secondary">
              <span className="font-mono text-ink-muted">SO {p.doc_no}</span>
              {p.item_code && <span className="font-mono text-ink-muted">{p.item_code}</span>}
              <span>{formatDate(p.complained_date || p.created_at)}</span>
              {p.resolution_method && (
                <span className="text-ink-muted">{resolutionLabel(p.resolution_method)}</span>
              )}
            </div>
            {p.complaint_issue && (
              <ExpandableText
                text={p.complaint_issue}
                lines={2}
                className="mt-1 text-ink-secondary"
              />
            )}
          </div>
        ))}
      </div>
    </PanelSection>
  );
}

function assrSlug(assrNo: string): string {
  return assrNo.replace(/[^A-Za-z0-9-]+/g, "-");
}


function PortalLinkRow({
  id,
  assrNo,
  existingToken,
  onGenerated,
  toast,
}: {
  id: number;
  assrNo: string;
  existingToken: string | null;
  onGenerated: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [busy, setBusy] = useState(false);
  const link = existingToken
    ? `${window.location.origin}/portal/case/${assrSlug(assrNo)}/${existingToken}`
    : null;

  async function generate() {
    setBusy(true);
    try {
      await api.post<{ token: string; path: string }>(`/api/assr/${id}/track-link`);
      onGenerated();
      toast.success("Portal link generated.");
    } catch (e: any) {
      toast.error(e?.message || "Failed to generate link");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-border bg-bg/40 p-3">
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Customer Portal Link
      </div>
      {link ? (
        <>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-[11px]"
            />
            <button
              onClick={() => {
                navigator.clipboard?.writeText(link);
                toast.success("Copied");
              }}
              className="rounded-md border border-border bg-surface px-2 py-1.5 text-[10px] font-semibold"
            >
              Copy
            </button>
          </div>
          <div className="mt-1.5 text-[10px] text-ink-muted">
            Permanent link. Paste into WhatsApp for the customer.
          </div>
        </>
      ) : (
        <>
          <div className="mb-1.5 text-[11px] text-ink-secondary">
            Share with the customer — they can view status, comment, and upload photos without logging in.
          </div>
          <button
            onClick={generate}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft/20 px-3 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent-soft/40 disabled:opacity-50"
          >
            {busy ? "Generating…" : "Generate Portal Link"}
          </button>
        </>
      )}
    </div>
  );
}


function SupplierPortalLinkRow({
  id,
  toast,
}: {
  id: number;
  toast: ReturnType<typeof useToast>;
}) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    try {
      const r = await api.post<{ token: string; path: string }>(
        `/api/assr/${id}/supplier-link`
      );
      setLink(`${window.location.origin}/portal/supplier/${r.token}`);
      toast.success("Supplier link generated.");
    } catch (e: any) {
      toast.error(e?.message || "Failed to generate link");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-border bg-bg/40 p-3">
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Supplier Portal Link
      </div>
      {link ? (
        <>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-[11px]"
            />
            <button
              onClick={() => {
                navigator.clipboard?.writeText(link);
                toast.success("Copied");
              }}
              className="rounded-md border border-border bg-surface px-2 py-1.5 text-[10px] font-semibold"
            >
              Copy
            </button>
          </div>
          <div className="mt-1.5 text-[10px] text-ink-muted">
            30-day link. Supplier can accept the job, send a quote, write remarks and add photos. Only Houzs moves the stage.
          </div>
        </>
      ) : (
        <>
          <div className="mb-1.5 text-[11px] text-ink-secondary">
            Share with the supplier — they can accept the job, send a quote,
            write remarks and add photos.
          </div>
          <button
            onClick={generate}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft/20 px-3 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent-soft/40 disabled:opacity-50"
          >
            {busy ? "Generating…" : "Generate Supplier Link"}
          </button>
        </>
      )}
    </div>
  );
}


function SalesPortalLinkRow({
  id,
  assrNo,
  toast,
}: {
  id: number;
  assrNo: string;
  toast: ReturnType<typeof useToast>;
}) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    try {
      const r = await api.post<{ token: string; path: string }>(
        `/api/assr/${id}/sales-link`
      );
      setLink(`${window.location.origin}/portal/case/${assrSlug(assrNo)}/${r.token}`);
      toast.success("Sales link generated.");
    } catch (e: any) {
      toast.error(e?.message || "Failed to generate link");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 rounded-md border border-border bg-bg/40 p-3">
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Sales Portal Link
      </div>
      {link ? (
        <>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 rounded-md border border-border bg-surface px-2 py-1.5 font-mono text-[11px]"
            />
            <button
              onClick={() => {
                navigator.clipboard?.writeText(link);
                toast.success("Copied");
              }}
              className="rounded-md border border-border bg-surface px-2 py-1.5 text-[10px] font-semibold"
            >
              Copy
            </button>
          </div>
          <div className="mt-1.5 text-[10px] text-ink-muted">
            Permanent link. Paste into WhatsApp for the salesperson.
          </div>
        </>
      ) : (
        <>
          <div className="mb-1.5 text-[11px] text-ink-secondary">
            Share with the salesperson — full stage progress for this case,
            and they can message the team. No costs or internal notes.
          </div>
          <button
            onClick={generate}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent-soft/20 px-3 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent-soft/40 disabled:opacity-50"
          >
            {busy ? "Generating…" : "Generate Sales Link"}
          </button>
        </>
      )}
    </div>
  );
}


function SurveyLinkButton({ id, toast }: { id: number; toast: ReturnType<typeof useToast> }) {
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function generate() {
    setBusy(true);
    try {
      const res = await api.post<{ token: string }>(`/api/assr/${id}/survey-token`);
      const url = `${window.location.origin}/survey/${res.token}`;
      setLink(url);
      let copied = false;
      try {
        await navigator.clipboard?.writeText(url);
        copied = true;
      } catch { }
      if (copied) toast.success("Survey link copied to clipboard");
      else toast.info("Survey link ready — copy it from the box below. Your browser wouldn't let us copy it for you.");
    } catch (e: any) {
      toast.error(e?.message || "We couldn't create the survey link. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      {link ? (
        <div className="rounded-md border border-border bg-bg/60 p-2">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
            Share this link with the customer
          </div>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={link}
              className="flex-1 rounded-md border border-border bg-surface px-2 py-1.5 text-[11px] font-mono outline-none"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              onClick={() => {
                navigator.clipboard?.writeText(link);
                toast.success("Copied");
              }}
              className="rounded-md border border-border bg-surface px-2 py-1.5 text-[10px] font-semibold text-ink hover:border-accent/40"
            >
              Copy
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={generate}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent-soft/20 px-3 py-1.5 text-[11px] font-semibold text-accent hover:bg-accent-soft/40 disabled:opacity-50"
        >
          {busy ? "Generating…" : "Generate Survey Link"}
        </button>
      )}
    </div>
  );
}


function ClosePrompt({
  onConfirm,
  onCancel,
  transitioning,
}: {
  onConfirm: (rating: number | null, notes: string) => Promise<void>;
  onCancel: () => void;
  transitioning: boolean;
}) {
  const [rating, setRating] = useState<number>(0);
  const [notes, setNotes] = useState("");

  const Stars = ({
    value,
    onChange,
  }: {
    value: number;
    onChange: (v: number) => void;
  }) => (
    <div className="mb-3 flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          onClick={() => onChange(value === n ? 0 : n)}
          className="rounded p-0.5 transition-colors hover:bg-amber-100 dark:hover:bg-amber-900/40"
        >
          <Star
            size={20}
            className={n <= value ? "fill-amber-400 text-amber-400" : "text-ink-muted"}
          />
        </button>
      ))}
      {value > 0 && <span className="ml-2 text-sm text-ink-secondary">{value}/5</span>}
    </div>
  );

  return (
    <div className="border-b border-border bg-amber-50/40 px-5 py-4">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Close Case — Customer Satisfaction
      </div>
      <Stars value={rating} onChange={setRating} />
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Satisfaction notes (optional)..."
        rows={2}
        className="mb-3 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary"
      />

      <div className="flex gap-2">
        <button
          onClick={() => onConfirm(rating || null, notes)}
          disabled={transitioning}
          className="rounded-md bg-err px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-50"
        >
          {transitioning ? "Closing..." : "Confirm Close"}
        </button>
        <button
          onClick={onCancel}
          className="rounded-md border border-border px-3 py-2 text-[12px] text-ink-secondary"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function VoidPrompt({
  onConfirm,
  onCancel,
  transitioning,
}: {
  onConfirm: (reason: string) => Promise<void>;
  onCancel: () => void;
  transitioning: boolean;
}) {
  const [reason, setReason] = useState("");
  return (
    <div className="border-b border-border bg-err/5 px-5 py-4">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-brand text-err">
        Void Case — Not Valid / Not Warranty-Covered
      </div>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Reason — why is this case not valid / not warranty-covered? (e.g. out of warranty, customer misuse, not a product defect)"
        rows={2}
        autoFocus
        className="mb-3 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-err"
      />
      <div className="flex gap-2">
        <button
          onClick={() => onConfirm(reason.trim())}
          disabled={transitioning || !reason.trim()}
          className="rounded-md bg-err px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-50"
        >
          {transitioning ? "Voiding..." : "Confirm Void"}
        </button>
        <button
          onClick={onCancel}
          className="rounded-md border border-border px-3 py-2 text-[12px] text-ink-secondary"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}


function LogisticsForm({
  assrId,
  users,
  onCreated,
  onCancel,
  toast,
}: {
  assrId: number;
  users: { id: number; name: string }[];
  onCreated: () => void;
  onCancel: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const [type, setType] = useState<"pickup" | "delivery">("pickup");
  const [date, setDate] = useState("");
  const [timeRange, setTimeRange] = useState("");
  const [assignedTo, setAssignedTo] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    try {
      await api.post(`/api/assr/${assrId}/logistics`, {
        type,
        scheduled_date: date || undefined,
        scheduled_time_range: timeRange || undefined,
        assigned_to: assignedTo ? parseInt(assignedTo, 10) : undefined,
        notes: notes || undefined,
      });
      onCreated();
    } catch (e: any) {
      toast.error(`Failed: ${e?.message || e}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded border border-border bg-bg/60 p-3">
      <div className="flex gap-2">
        <select
          value={type}
          onChange={(e) => setType(e.target.value as any)}
          className="rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
        >
          <option value="pickup">Pickup</option>
          <option value="delivery">Delivery</option>
        </select>
        <DateField
          fullWidth
          value={date}
          onChange={(iso) => setDate(iso)}
          className="flex-1 rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
        />
      </div>
      <input
        value={timeRange}
        onChange={(e) => setTimeRange(e.target.value)}
        placeholder="Time range (e.g. 9AM-12PM)"
        className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
      />
      <select
        value={assignedTo}
        onChange={(e) => setAssignedTo(e.target.value)}
        className="w-full appearance-none rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
      >
        <option value="">Assign to...</option>
        {users.map((u) => (
          <option key={u.id} value={u.id}>{u.name}</option>
        ))}
      </select>
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Notes (optional)"
        rows={2}
        className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm outline-none focus:border-primary"
      />
      <div className="flex gap-2">
        <button
          onClick={submit}
          disabled={submitting}
          className="rounded-md bg-accent px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
        >
          {submitting ? "Scheduling..." : "Schedule"}
        </button>
        <button
          onClick={onCancel}
          className="rounded-md border border-border px-3 py-1.5 text-[11px] text-ink-secondary"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Supplier (creditor) field with manual assignment ──────────
// Auto-resolve (PO, else SO supplier — HC-0130) stays the default; when
// neither has one, staff search the local creditors mirror or register a
// new supplier on the spot. Manual picks set creditor_source='manual' so
// the auto-resolver / bulk stock refresh won't overwrite them; "Resolve
// now" hands the link back to the auto path.
function SupplierField({ c, id, detail, toast, onUpdated }: {
  c: any;
  id: number;
  detail: ReturnType<typeof useQuery>;
  toast: ReturnType<typeof useToast>;
  onUpdated: () => void;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  type Supplier = { creditor_code: string; company_name: string | null; phone1: string | null };
  const [found, setFound] = useState<Supplier[] | "searching" | "failed">("searching");
  const [tries, setTries] = useState(0);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || adding) return;
    let latest = true;
    setFound("searching");
    const handle = setTimeout(async () => {
      try {
        const res = await api.get<{ results: Supplier[] }>(
          `/api/assr/creditors/search?q=${encodeURIComponent(q.trim())}`
        );
        if (latest) setFound(res.results);
      } catch {
        if (latest) setFound("failed");
      }
    }, 250);
    return () => {
      latest = false;
      clearTimeout(handle);
    };
  }, [q, open, adding, tries]);

  if (isSalesStaff(user)) return null;

  async function assign(code: string | null) {
    setSaving(true);
    try {
      await api.post(`/api/assr/${id}/set-creditor`, { creditor_code: code });
      toast.success(code ? "Supplier linked" : "Supplier unlinked");
      setOpen(false);
      setAdding(false);
      detail.reload();
      onUpdated();
    } catch (e: any) {
      toast.error(e?.message || "Failed to set supplier");
    } finally {
      setSaving(false);
    }
  }

  async function createAndAssign() {
    if (!newName.trim()) {
      toast.error("Supplier name is required");
      return;
    }
    setSaving(true);
    try {
      const res = await api.post<{ creditor_code: string }>(`/api/assr/creditors/create`, {
        company_name: newName.trim(),
        creditor_code: newCode.trim() || undefined,
        phone: newPhone.trim() || undefined,
      });
      await api.post(`/api/assr/${id}/set-creditor`, { creditor_code: res.creditor_code });
      toast.success(`Supplier ${res.creditor_code} created & linked`);
      setOpen(false);
      setAdding(false);
      setNewName("");
      setNewCode("");
      setNewPhone("");
      detail.reload();
      onUpdated();
    } catch (e: any) {
      toast.error(e?.message || "Failed to create supplier");
    } finally {
      setSaving(false);
    }
  }

  const inputCls =
    "w-full rounded-md border border-border bg-bg px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-primary";

  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-brand text-ink-muted">
        Supplier
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="ml-auto text-[10px] font-semibold normal-case tracking-normal text-accent hover:underline"
        >
          {open ? "Close" : c.creditor_code ? "Change" : "Set manually"}
        </button>
      </div>
      <div className="rounded-md border border-border bg-bg/40 px-3 py-2 text-[12.5px]">
        {c.creditor_code ? (
          <>
            <div className="font-semibold text-ink">
              {c.creditor_name || c.creditor_code}
            </div>
            <div className="font-mono text-[10px] text-ink-muted">
              {c.creditor_code}
              {c.creditor_source === "manual" ? " · manual" : c.creditor_source === "po" ? " · from PO" : c.creditor_source === "so" ? " · from SO" : ""}
            </div>
          </>
        ) : c.item_code ? (
          <div className="flex items-center justify-between gap-2">
            <div className="text-[11px] text-ink-muted">
              Not resolved yet for{" "}
              <span className="font-mono text-ink">{c.item_code}</span>.
            </div>
            <button
              onClick={async () => {
                try {
                  const res = await api.post<{
                    creditor_code: string | null;
                    message?: string;
                  }>(`/api/assr/${id}/resolve-creditor`);
                  if (res.creditor_code) {
                    toast.success(res.message || "Creditor resolved");
                  } else {
                    toast.error(
                      res.message || "No supplier on this item's PO or SO"
                    );
                  }
                  detail.reload();
                  onUpdated();
                } catch (e: any) {
                  toast.error(`Resolve failed: ${e?.message || e}`);
                }
              }}
              className="shrink-0 rounded-md border border-accent/40 bg-accent-soft/40 px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-accent transition-colors hover:bg-accent-soft/70"
            >
              Resolve now
            </button>
          </div>
        ) : (
          <div className="text-[11px] text-ink-muted">
            Not resolved. Set an item code to auto-link, or set the supplier manually.
          </div>
        )}
      </div>
      {open && (
        <div className="mt-2 rounded-md border border-border bg-surface p-2.5">
          {!adding ? (
            <>
              <input
                autoFocus
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search supplier name or code…"
                className={inputCls}
              />
              <div className="mt-1.5 max-h-44 overflow-auto">
                {found === "searching" ? (
                  <div className="px-1 py-2 text-[11px] text-ink-muted">Searching…</div>
                ) : found === "failed" ? (
                  <LoadFailed
                    className="px-1 py-2"
                    text="Couldn't search the suppliers. This one may already be listed."
                    onRetry={() => setTries((n) => n + 1)}
                  />
                ) : found.length ? (
                  found.map((r) => (
                    <button
                      key={r.creditor_code}
                      type="button"
                      disabled={saving}
                      onClick={() => assign(r.creditor_code)}
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-accent-soft/30 disabled:opacity-50"
                    >
                      <span className="truncate font-medium text-ink">
                        {r.company_name || r.creditor_code}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-ink-muted">
                        {r.creditor_code}
                      </span>
                    </button>
                  ))
                ) : (
                  <div className="px-1 py-2 text-[11px] text-ink-muted">
                    No suppliers match.
                  </div>
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between border-t border-border-subtle/60 pt-1.5">
                {Array.isArray(found) && (
                  <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="text-[11px] font-semibold text-accent hover:underline"
                  >
                    + New supplier
                  </button>
                )}
                {c.creditor_code && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => assign(null)}
                    className="ml-auto text-[11px] text-ink-muted transition-colors hover:text-err"
                  >
                    Unlink current
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-1.5">
              <input
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Supplier name *"
                className={inputCls}
              />
              <input
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder="Creditor code (optional, e.g. 400-A0001)"
                className={cn(inputCls, "font-mono")}
              />
              <input
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="Phone (optional)"
                className={inputCls}
              />
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={createAndAssign}
                  disabled={saving}
                  className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Create & link"}
                </button>
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="text-[11px] text-ink-muted hover:underline"
                >
                  Back to search
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ItemQtyStepper({ caseId, item, disabled, onSaved, toast }: {
  caseId: number;
  item: any;
  disabled?: boolean;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const qty = Math.max(1, Number(item.qty ?? 1));
  const [saving, setSaving] = useState(false);

  async function set(next: number) {
    const clamped = Math.max(1, Math.round(next));
    if (clamped === qty || saving) return;
    setSaving(true);
    try {
      await api.patch(`/api/assr/${caseId}/items/${item.id}`, { qty: clamped });
      onSaved();
    } catch (e: any) {
      toast.error(e?.message || "Failed to update quantity");
    } finally {
      setSaving(false);
    }
  }

  if (disabled) {
    return <span className="text-[11px] text-ink-muted">&times;{qty}</span>;
  }
  return (
    <div className="flex items-center gap-0.5 rounded border border-border bg-bg/50">
      <button
        type="button"
        onClick={() => set(qty - 1)}
        disabled={saving || qty <= 1}
        className="px-1.5 py-0.5 text-[12px] font-bold text-ink-muted hover:text-ink disabled:opacity-40"
        title="Decrease quantity"
      >
        −
      </button>
      <NumberInput
        sign="unsigned"
        decimal={false}
        value={qty}
        onValueChange={(n) => set(n ?? 1)}
        disabled={saving}
        className="w-8 border-x border-border bg-transparent py-0.5 text-center text-[11px] font-semibold text-ink outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        title="Quantity"
      />
      <button
        type="button"
        onClick={() => set(qty + 1)}
        disabled={saving}
        className="px-1.5 py-0.5 text-[12px] font-bold text-ink-muted hover:text-ink disabled:opacity-40"
        title="Increase quantity"
      >
        +
      </button>
    </div>
  );
}

function ItemCartonStepper({ caseId, item, disabled, onSaved, toast }: {
  caseId: number;
  item: any;
  disabled?: boolean;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const qtyCarton = Math.max(1, Number(item.qty_carton ?? 1));
  const [saving, setSaving] = useState(false);

  async function set(next: number) {
    const clamped = Math.max(1, Math.round(next));
    if (clamped === qtyCarton || saving) return;
    setSaving(true);
    try {
      await api.patch(`/api/assr/${caseId}/items/${item.id}`, { qty_carton: clamped });
      onSaved();
    } catch (e: any) {
      toast.error(e?.message || "Failed to update carton quantity");
    } finally {
      setSaving(false);
    }
  }

  if (disabled) {
    return <span className="text-[11px] text-ink-muted">&times;{qtyCarton}</span>;
  }
  return (
    <div className="flex items-center gap-0.5 rounded border border-border bg-bg/50">
      <button
        type="button"
        onClick={() => set(qtyCarton - 1)}
        disabled={saving || qtyCarton <= 1}
        className="px-1.5 py-0.5 text-[12px] font-bold text-ink-muted hover:text-ink disabled:opacity-40"
        title="Decrease cartons"
      >
        −
      </button>
      <NumberInput
        sign="unsigned"
        decimal={false}
        value={qtyCarton}
        onValueChange={(n) => set(n ?? 1)}
        disabled={saving}
        className="w-8 border-x border-border bg-transparent py-0.5 text-center text-[11px] font-semibold text-ink outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        title="Cartons"
      />
      <button
        type="button"
        onClick={() => set(qtyCarton + 1)}
        disabled={saving}
        className="px-1.5 py-0.5 text-[12px] font-bold text-ink-muted hover:text-ink disabled:opacity-40"
        title="Increase cartons"
      >
        +
      </button>
    </div>
  );
}

// Audience-split since Nick 2026-07-21 (remark 分别给客户和 Supplier):
// field='remark' prints on the customer copy, 'supplier_remark' on the
// Supplier Service Order. A tiny fixed-width label keeps the two rows
// tellable-apart once both carry text.
function ItemRemarkInput({ caseId, item, field, label, placeholder, disabled, onSaved, toast }: {
  caseId: number;
  item: any;
  field: "remark" | "supplier_remark";
  label: string;
  placeholder: string;
  disabled?: boolean;
  onSaved: () => void;
  toast: ReturnType<typeof useToast>;
}) {
  const current = String(item[field] ?? "");
  const [draft, setDraft] = useState(current);
  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setDraft(String(item[field] ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, item[field]]);
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  async function commit() {
    if (draft.trim() === current.trim()) return;
    try {
      await api.patch(`/api/assr/${caseId}/items/${item.id}`, {
        [field]: draft.trim() || null,
      });
      toast.success(`${label} remark saved`);
      onSaved();
    } catch (e: any) {
      toast.error(e?.message || "Failed to save remark");
    }
  }

  if (disabled && !current) return null;
  return (
    <div className="mt-1 flex items-start gap-1.5">
      <span className="mt-1 w-[52px] shrink-0 text-[8.5px] font-bold uppercase tracking-wider text-ink-muted">
        {label}
      </span>
      <textarea
        ref={taRef}
        rows={1}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          const el = e.currentTarget;
          if (e.altKey) {
            const start = el.selectionStart ?? draft.length;
            const end = el.selectionEnd ?? draft.length;
            setDraft(draft.slice(0, start) + "\n" + draft.slice(end));
            requestAnimationFrame(() => {
              el.selectionStart = el.selectionEnd = start + 1;
            });
          } else {
            el.blur();
          }
        }}
        disabled={disabled}
        placeholder={placeholder}
        title="Enter to save · Alt+Enter for a new line"
        className="w-full resize-none overflow-hidden rounded bg-bg/60 px-2 py-1 text-[11.5px] leading-snug text-ink outline-none placeholder:text-ink-muted/60 focus:ring-1 focus:ring-primary/30 disabled:opacity-60"
      />
    </div>
  );
}


function FilePreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");

  useEffect(() => {
    if (!isImage && !isVideo) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  return (
    <div className="group relative overflow-hidden rounded-md border border-border bg-bg">
      {isImage && url ? (
        <img src={url} alt={file.name} className="h-20 w-full object-cover" />
      ) : isVideo && url ? (
        <video src={url} className="h-20 w-full object-cover" muted />
      ) : (
        <div className="flex h-20 items-center justify-center text-[11px] text-ink-muted">
          PDF
        </div>
      )}
      <button
        onClick={onRemove}
        className="absolute right-0.5 top-0.5 rounded-full bg-ink/70 p-0.5 text-white opacity-0 transition-opacity hover:bg-err group-hover:opacity-100"
        title="Remove"
      >
        <Trash2 size={10} />
      </button>
      <div className="truncate px-1.5 py-1 text-[9px] text-ink-muted">{file.name}</div>
    </div>
  );
}


function AttachmentThumb({ att, onClick, onVisibilityChange, onArchive }: {
  att: AssrAttachment & { source?: string; visible_to_customer?: number };
  onClick?: () => void;
  onVisibilityChange?: (visible: boolean) => void;
  onArchive?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const toast = useToast();
  const isImage = att.content_type?.startsWith("image/");
  const isVideo = att.content_type?.startsWith("video/");
  const isPdf = isPdfAttachment(att.content_type);

  async function openPdf(): Promise<void> {
    try {
      await openAssrAttachment(att.r2_key, att.content_type, att.file_name ?? null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not open the file");
    }
  }

  useEffect(() => {
    if (!isImage) return;
    let revoked = false;
    loadThumbFirst((p) => api.fetchBlobUrl(p), `/api/assr/attachments/${att.r2_key}`)
      .then((u) => {
        if (!revoked) setUrl(u);
      })
      .catch((err) => {
        console.warn("[assr-thumb] attachment load failed:", err);
      });
    return () => { revoked = true; if (url) URL.revokeObjectURL(url); };
  }, [att.r2_key]);

  const isCustomer = att.source === "customer";
  const isVisible = (att.visible_to_customer ?? 1) === 1;

  return (
    <div className={cn(
      "group relative overflow-hidden rounded-md border bg-bg",
      isCustomer ? "border-accent/40" : "border-border",
      !isVisible && "opacity-60"
    )}>
      <button
        type="button"
        onClick={isPdf ? () => void openPdf() : onClick}
        disabled={isPdf ? false : (!isImage && !isVideo) || !onClick}
        className="block w-full text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        aria-label={isImage ? "View full-size photo" : isVideo ? "Play video" : isPdf ? `Open ${att.file_name || "PDF"}` : att.category}
      >
        {isImage && url ? (
          <img
            src={url}
            alt={att.file_name || ""}
            className="h-20 w-full object-cover transition-transform duration-200 group-hover:scale-105"
          />
        ) : isVideo ? (
          <div className="flex h-20 w-full flex-col items-center justify-center gap-1 bg-ink/80 text-white transition-colors group-hover:bg-ink/70">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20">
              <Play size={13} className="ml-0.5" />
            </span>
            <span className="text-[9px] font-semibold uppercase tracking-wider">Video</span>
          </div>
        ) : isPdf ? (
          <div className="flex h-20 w-full flex-col items-center justify-center gap-1 text-ink-muted transition-colors group-hover:bg-accent/5 group-hover:text-ink">
            <FileText size={20} />
            <span className="text-[9px] font-semibold uppercase tracking-wider">PDF</span>
          </div>
        ) : (
          <div className="flex h-20 items-center justify-center text-[11px] text-ink-muted">
            File
          </div>
        )}
      </button>
      <div className="flex items-center justify-between px-1.5 py-1 text-[9px] text-ink-muted">
        <span className="truncate" title={att.file_name ?? undefined}>{isImage || isVideo ? att.category : att.file_name || att.category}</span>
        {isCustomer && <span className="text-accent font-semibold">CUSTOMER</span>}
      </div>
      <div className="absolute right-0.5 top-0.5 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        {onVisibilityChange && (
          <button
            onClick={(e) => { e.stopPropagation(); onVisibilityChange(!isVisible); }}
            className="rounded-full bg-ink/70 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-accent"
            title={isVisible ? "Hide from customer" : "Show to customer"}
          >
            {isVisible ? "Hide" : "Show"}
          </button>
        )}
        {onArchive && (
          <button
            onClick={(e) => { e.stopPropagation(); onArchive(); }}
            className="rounded-full bg-ink/70 p-1 text-white hover:bg-err"
            title="Archive attachment"
          >
            <Trash2 size={9} />
          </button>
        )}
      </div>
    </div>
  );
}

function StaffLightbox({
  attachments,
  index,
  onChange,
  onClose,
}: {
  attachments: Array<AssrAttachment & { source?: string; visible_to_customer?: number }>;
  index: number;
  onChange: (i: number) => void;
  onClose: () => void;
}) {
  const mediaIndices = useMemo(
    () => attachments
      .map((a, i) => {
        const t = a.content_type || "";
        return t.startsWith("image/") || t.startsWith("video/") ? i : -1;
      })
      .filter((i) => i >= 0),
    [attachments]
  );
  const currentMediaPos = mediaIndices.indexOf(index);

  const att = attachments[index];
  const [url, setUrl] = useState<string | null>(null);

  const go = useCallback(
    (delta: number) => {
      if (currentMediaPos < 0 || mediaIndices.length === 0) return;
      const nextPos = (currentMediaPos + delta + mediaIndices.length) % mediaIndices.length;
      onChange(mediaIndices[nextPos]);
    },
    [currentMediaPos, mediaIndices, onChange]
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "ArrowRight") go(1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, onClose]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    setLoadError(null);
    let revoked = false;
    api.fetchBlobUrl(`/api/assr/attachments/${att.r2_key}`)
      .then((u) => { if (!revoked) setUrl(u); })
      .catch((e: unknown) => {
        if (revoked) return;
        setLoadError(
          e instanceof Error && e.message
            ? e.message
            : "We couldn't load this attachment. Please try again.",
        );
      });
    return () => { revoked = true; if (url) URL.revokeObjectURL(url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [att.r2_key]);

  if (typeof document === "undefined") return null;

  const isCustomer = att.source === "customer";
  const isHidden = (att.visible_to_customer ?? 1) === 0;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-sm animate-fade-in"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="absolute inset-x-0 top-0 flex items-center justify-between gap-3 px-4 py-3 text-white sm:px-6 sm:py-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 text-[11px] uppercase tracking-[2pt]">
          <span className="rounded-full border border-white/30 px-2 py-0.5 font-semibold">
            {att.category}
          </span>
          {isCustomer && (
            <span className="rounded-full bg-accent/90 px-2 py-0.5 font-semibold">
              Customer
            </span>
          )}
          {isHidden && (
            <span className="rounded-full border border-white/50 bg-white/10 px-2 py-0.5 font-semibold">
              Hidden
            </span>
          )}
          {mediaIndices.length > 1 && (
            <span className="font-mono text-[10px] text-white/60">
              {currentMediaPos + 1} / {mediaIndices.length}
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          aria-label="Close"
          className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
        >
          <X size={18} />
        </button>
      </div>

      {mediaIndices.length > 1 && (
        <>
          <button
            onClick={(e) => { e.stopPropagation(); go(-1); }}
            aria-label="Previous"
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20 sm:left-6"
          >
            <ChevronLeft size={22} />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); go(1); }}
            aria-label="Next"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20 sm:right-6"
          >
            <ChevronRight size={22} />
          </button>
        </>
      )}

      <div
        className="relative flex max-h-[90vh] max-w-[92vw] items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        {url ? (
          (att.content_type || "").startsWith("video/") ? (
            <video
              src={url}
              controls
              autoPlay
              playsInline
              className="max-h-[88vh] max-w-[92vw] rounded shadow-2xl"
            />
          ) : (
            <img
              src={url}
              alt={att.file_name || att.category}
              className="max-h-[88vh] max-w-[92vw] select-none object-contain shadow-2xl"
              draggable={false}
            />
          )
        ) : loadError ? (
          <div
            role="alert"
            className="flex h-64 w-72 flex-col items-center justify-center gap-2 rounded bg-white/5 px-4 text-center text-[12px] leading-relaxed text-white/80"
          >
            <span className="font-semibold text-white">
              This attachment couldn't be opened
            </span>
            <span>{loadError}</span>
          </div>
        ) : (
          <div className="flex h-64 w-64 items-center justify-center rounded bg-white/5 text-white/60">
            Loading…
          </div>
        )}
      </div>

      {att.file_name && (
        <div
          className="absolute inset-x-0 bottom-0 px-4 py-3 text-center text-[11px] text-white/70 sm:py-4"
          onClick={(e) => e.stopPropagation()}
        >
          {att.file_name}
        </div>
      )}
    </div>,
    document.body
  );
}
