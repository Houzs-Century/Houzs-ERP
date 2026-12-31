import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { formatPhone } from "../../../shared/src/vendor/shared/phone";
import { MobileVirtualList } from "./MobileVirtualList";
import { MobileGantt } from "./MobileGantt";
import { MediaLightbox, type MediaItem } from "../components/MediaLightbox";
import { SearchProgress } from "../components/SearchProgress";
import { useSearchResultTransition } from "../hooks/useServerSearch";
import { booleanPreference, useIdentityPreference } from "../hooks/useIdentityPreference";
import { useAuth } from "../auth/AuthContext";
import { useMayReadScmArea, usePeopleNames } from "../hooks/peopleReads";
import { useNotifications } from "../hooks/useNotifications";
import { isSalesNonDirector, isSalesDirectorUser, canLogSalesEntry, canCreateEvent, quickActionAccess } from "../auth/salesAccess";
import { NewProjectSheet } from "./MobileNewProject";
import { capability } from "../auth/capabilities";
import { roleLabelAdmitsRole } from "../auth/roleLabelAdmits";
import { readProjectAccess, projectAccessUnresolved, holdsChecklistApproval } from "../auth/projectAccess";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { usePrompt } from "../vendor/scm/components/PromptDialog";
import { formatCurrency, formatDate, todayInAppTz } from "../lib/utils";
import { pmsStageLabel, pmsStageVariant, type PmsStageVariant } from "../vendor/scm/lib/pms-status";
import { ledgerCategoryLabel } from "../vendor/scm/lib/pms-ledger-categories";
import { isReviewableTitle } from "../vendor/scm/lib/pms-reviewable-titles";
import { PROJECT_STATUS_OPTIONS, paymentPillOptions } from "../vendor/scm/lib/pms-project-status";
import "./mobile.css";
import { fmtTime } from "../../../shared/src/vendor/shared/format";
import { DateField } from "../vendor/scm/components/DateField";
import { EditProjectSheet } from "./MobileEditProjectSheet";
import { DefectActionsCtx, DefectFileActions, type AttachmentAction } from "./MobilePmsDefectActions";
import { canPurchaseDefect, canReviewDefect } from "../pages/projects/defectReviewer";
import { PROJECT_STAGES, projectStage, setupArrangedOf, driverKeyedOf } from "../pages/projects/projectStage";
import {
  SalesDocsCard, BigFilePreview, ReviewBadge, ReviewButtons, R2Thumb, UploadGlyph,
  CREW_DOC_TILES, DEFECT_REVIEW_TILES,
  autoSubmitReviewable, checklistReviewVisible, removeChecklistAttachment,
  mimeFromKey, humanize, roleColor, roleLabelParts, formatRoleLabel,
  type ChecklistItem, type TaskAttachment, type DocTile,
  type NotifyFn, type ConfirmFn, type PromptFn, type SetBusy,
} from "./MobilePmsDocCard";
import { floorPlanTileVisible } from "./MobilePmsFloorPlanTiles";
import { MobilePmsSalesOrders } from "./MobilePmsSalesOrders";
import { MobilePmsPosSales, useMobileProjectPosSales } from "./MobilePmsPosSales";
import { MobilePmsSalesBills, useMobileProjectSalesBills, type MobileProjectSalesBillsQuery } from "./MobilePmsSalesBills";
import { MobileProjectChat, MOBILE_PROJECT_CHAT_ID } from "./MobileProjectChat";
import { fmtRmSen, notOpenedByRepId } from "../lib/projectSalesBills";
import { saleAmountRm, validateSaleAmount } from "./saleAmount";
import { SoloSafeName, useCanSeeSoloOrganizer, isSoloMasked, shownProjectName } from "../pages/projects/SoloSafeName";
import type { EventPnl } from "../pages/projects/types";
import type { DetailForecast, LastEventExpoMap } from "../pages/projects/forecastLayers";
import { LastEventExpoMapBlock } from "../pages/projects/LastEventExpoMap";
import { MobileForecastLines } from "./MobilePmsForecast";
import { PhoneRetry, readStateOf } from "./PhoneRetry";
import { FullPageButton } from "./FullPageButton";


type ProjectListRow = {
  id: number;
  code: string;
  name: string;
  stage: string | null;
  status: string | null;
  brand: string | null;
  start_date: string | null;
  end_date: string | null;
  state: string | null;
  venue: string | null;
  booth_no: string | null;
  event_type_name: string | null;
  progress_pct?: number | null;
  pic_name: string | null;
  active_section_name?: string | null;
  sections_total?: number;
  sections_complete?: number;
  // Sales-only progress (owner 2026-07-21): counts over role_label
  // 'SALES PIC' tasks — done = status done/na OR carries a live attachment.
  // Drives the sales cohort's list pill + % instead of the admin sections.
  sales_tasks_total?: number;
  sales_tasks_done?: number;
};

type ListResponse = {
  data?: ProjectListRow[];
  projects?: ProjectListRow[];
  rows?: ProjectListRow[];
  total?: number;
};


type TasklistSection = {
  id: number;
  name: string;
  sort_order: number;
};

type SectionProgress = {
  id: number;
  name: string;
  sort_order: number;
  total: number;
  done: number;
  na: number;
  complete: number;
};

type SalesAttendee = {
  sales_rep_id: number;
  rep_code: string | null;
  rep_name: string | null;
  user_name: string | null;
};

type PhasePhoto = {
  id: number;
  phase: "setup" | "dismantle" | string;
  r2_key: string | null;
  caption: string | null;
  uploaded_by_name?: string | null;
  uploaded_at?: string | null;
};

type ProjectDetail = {
  project: {
    id: number;
    code: string;
    name: string;
    stage: string | null;
    status: string | null;
    brand: string | null;
    start_date: string | null;
    end_date: string | null;
    state: string | null;
    venue: string | null;
    venue_address?: string | null;
    booth_no: string | null;
    organizer?: string | null;
    event_type_name?: string | null;
    duration_days?: number | null;
    pic_id?: number | null;
    pic_name?: string | null;
    pic_phone?: string | null;
    payment_status?: string | null;
    archived_at?: string | null;
    setup_start_at?: string | null;
    dismantle_start_at?: string | null;
    setup_driver_user_id?: number | null;
    dismantle_driver_user_id?: number | null;
    setup_lorry_id?: number | null;
    dismantle_lorry_id?: number | null;
    setup_driver_name?: string | null;
    dismantle_driver_name?: string | null;
    setup_lorry_plate?: string | null;
    dismantle_lorry_plate?: string | null;
    setup_crew?: string | null;
    dismantle_crew?: string | null;
  };
  stock_transfers?: StockTransfer[];
  finance: {
    rental: number | null;
    contractor_cost: number | null;
    license_fee: number | null;
    misc_cost: number | null;
    deposit_refund: number | null;
    total_sales: number | null;
  } | null;
  finance_lines?: FinanceLine[];
  /** The two P&Ls (owner 2026-10-16; backend services/eventPnl.ts) — the same
   *  figures the desktop event page shows. Null on an older server. */
  finance_pnl?: EventPnl | null;
  finance_forecast?: DetailForecast | null;
  last_event_expo_map?: LastEventExpoMap | null;
  checklist?: ChecklistItem[];
  checklist_attachments?: TaskAttachment[];
  sections?: TasklistSection[];
  section_progress?: SectionProgress[];
  sales_attendees?: SalesAttendee[];
  attachments?: ProjectAttachment[];
  _access?: {
    level?: string;
    pms?: { canFinancial?: boolean; canEdit?: boolean; canPayment?: boolean; canSetupDismantle?: boolean; role?: string };
  };
};

type StockTransfer = {
  id: number;
  direction?: string | null;
  confirmed?: number | boolean | null;
  confirmed_at?: string | null;
  confirmedAt?: string | null;
  created_by_name?: string | null;
  createdByName?: string | null;
  confirmed_by_name?: string | null;
  confirmedByName?: string | null;
  transferred_at?: string | null;
  transferredAt?: string | null;
  record_r2_key?: string | null;
  recordR2Key?: string | null;
  file_name?: string | null;
  fileName?: string | null;
};

type FinanceLine = {
  id: number;
  kind: string;
  category: string;
  description?: string | null;
  amount: number;
  occurred_at?: string | null;
  occurredAt?: string | null;
  r2_key?: string | null;
  r2Key?: string | null;
  file_name?: string | null;
  fileName?: string | null;
  created_by_name?: string | null;
  createdByName?: string | null;
  auto_source?: string | null;
  autoSource?: string | null;
  source?: string | null;
  source_id?: number | null;
  doc_no?: string | null;
};

type ProjectAttachment = {
  id: number;
  category?: string | null;
  r2_key?: string | null;
  r2Key?: string | null;
  file_name?: string | null;
  fileName?: string | null;
  mime_type?: string | null;
  mimeType?: string | null;
  uploader_name?: string | null;
  uploaderName?: string | null;
  created_at?: string | null;
  createdAt?: string | null;
};

type Lorry = { id: number; plate: string | null; type?: string | null; is_internal?: boolean | null };

type SalesRepOption = { id: number; code: string | null; name: string | null };
type StaffOption = { user_id: number; name: string | null; email: string };
type FleetStaff = { id: number; name: string | null; role_name: string | null; phone?: string | null; company_phone?: string | null; companyPhone?: string | null };


function pick<T>(...vals: (T | null | undefined)[]): T | null {
  for (const v of vals) if (v != null) return v;
  return null;
}

const dm = (d: string | null | undefined) => formatDate(d);
const dOnly = (d: string | null | undefined) => dm(d);
const tOnly = (d: string | null | undefined) => {
  const m = d ? /T(\d{2}:\d{2})/.exec(d) : null;
  return m ? m[1] : fmtTime(d);
};
const uploaderCredit = (photo: PhasePhoto | undefined) => {
  if (!photo) return "Not uploaded yet";
  const who = photo.uploaded_by_name?.trim();
  const when = photo.uploaded_at ? `${dm(photo.uploaded_at)} ${tOnly(photo.uploaded_at)}` : null;
  return ["Uploaded by " + (who || "crew"), when].filter(Boolean).join(" · ");
};

export function MobilePMS({
  onBack,
  initialProjectId,
  onCreateSO,
  onCreateCase,
}: {
  onBack?: () => void;
  initialProjectId?: number;
  /** Owner 2026-11-09 "letak balik button tu": the + speed-dial on the project
   *  detail reuses these from MobileApp so New Sales Order and New Service Case
   *  reach the same screens the Orders-tab FAB opens — one setScreen path per
   *  action, not a duplicated navigation surface. */
  onCreateSO?: () => void;
  onCreateCase?: () => void;
}) {
  const [openId, setOpenId] = useState<number | null>(initialProjectId ?? null);
  const [direct, setDirect] = useState<boolean>(initialProjectId != null);
  const [creating, setCreating] = useState(false);

  const listScroll = useRef(0);

  if (openId != null) {
    return (
      <ProjectDetailView
        id={openId}
        onBack={() => (direct ? onBack?.() : setOpenId(null))}
        onCreateSO={onCreateSO ?? null}
        onCreateCase={onCreateCase ?? null}
        onCreateProject={() => { setOpenId(null); setDirect(false); setCreating(true); }}
      />
    );
  }
  return (
    <ProjectListView
      onOpen={(id) => { setDirect(false); setOpenId(id); }}
      onBack={onBack}
      scrollMemory={listScroll}
      creating={creating}
      setCreating={setCreating}
    />
  );
}

type StageVariant = PmsStageVariant;
const stageLabel = pmsStageLabel;
const stageVariant = pmsStageVariant;

const STAGE_TINT: Record<StageVariant, { bg: string; fg: string }> = {
  neutral: { bg: "var(--hz-dk-surface-2, #eef0ec)", fg: "var(--hz-dk-ink-muted, #767b6e)" },
  open: { bg: "var(--hz-dk-warning-bg, #f6efd9)", fg: "var(--hz-dk-warning-text, #6e4d12)" },
  "in-progress": { bg: "var(--hz-dk-synced-bg, #e2f0e9)", fg: "var(--hz-dk-synced, #2f8a5b)" },
  closed: { bg: "var(--hz-dk-surface-2, #eef0ec)", fg: "var(--hz-dk-ink-muted, #767b6e)" },
  error: { bg: "var(--hz-dk-err-bg, #f7e7e5)", fg: "var(--hz-dk-err, #a13a34)" },
};

const STAGE_FILTERS: [string, string][] = [
  ["all", "All"],
  ["draft", "Draft"],
  ["setup", "Setup"],
  ["live", "Live"],
  ["dismantle", "Dismantle"],
  ["completed", "Completed"],
];

const PMS_PAGE_SIZE = 30;

function ProjectListView({
  onOpen,
  onBack,
  scrollMemory,
  creating,
  setCreating,
}: {
  onOpen: (id: number) => void;
  onBack?: () => void;
  scrollMemory?: { current: number };
  creating: boolean;
  setCreating: (v: boolean) => void;
}) {
  const { can, user } = useAuth();
  // Owner 2026-07-21: the sales cohort's list rows show progress over THEIR
  // OWN deliverables (SALES PIC tasks) — the admin section chip ("CONTRACT
  // 2/6") and all-task % meant nothing to a salesperson.
  const salesList = isSalesNonDirector(user);
  const [q, setQ] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  // "My events" — drivers/helpers (tick-only, no projects.write) land on the
  // events they're crewed on (setup/dismantle assignment, FK or crew JSON;
  // owner 2026-07-16) with "All" one tap away. Everyone else sees the normal
  // full list with no extra chip.
  const tickOnly = can("projects.checklist.tick") && !can("projects.write");
  const [assignedOnly, setAssignedOnly] = useState<boolean | null>(null);
  const showAssigned = tickOnly && (assignedOnly ?? true);
  // Owner 2026-07-23: every role gets My Pending on mobile too — the same
  // server-side role lanes as the desktop checkbox (my_pending=1). Rows come
  // back timeline-ordered (soonest event first) with my_pending_titles chips
  // saying WHY each row is the caller's; a completed/submitted task drops the
  // row server-side.
  // Shares the DESKTOP checkbox's stored preference (owner 2026-09-09) so the
  // daily reminder can arm the same filter on either shell.
  const [myPendingOn, setMyPendingOn] = useIdentityPreference("projects:myPending", false, booleanPreference);
  // New-event sheet (owner 2026-07-31), gated by canCreateEvent below.
  // `creating`/`setCreating` now come from MobilePMS so the detail-view + FAB
  // can open it after closing itself back to the list.
  const notify = useNotify();
  // Owner 2026-07-21: field/sales roles (Sales Executive/Manager except Sales
  // Director, plus Driver/Helper/Storekeeper) get a slimmed filter bar — only
  // "My events", "Setup", "Dismantle" (no All / Draft / Live / Completed).
  const _pos = (user?.position_name ?? "").trim();
  const _dept = (user?.department_name ?? "").trim();
  const _isDirector = !!user?.permissions?.includes("*") || /\b(super admin|sales director|finance manager)\b/i.test(_pos);
  const _isCrew = /\b(driver|helper)\b/i.test(_pos) || /storekeeper/i.test(_pos) || /^warehouse crew/i.test(_pos);
  const _isSalesExec = (/sales/i.test(_dept) || /^sales/i.test(_pos)) && !_isDirector;
  const restrictedCohort = _isCrew || _isSalesExec;
  const visibleStageFilters = restrictedCohort
    ? STAGE_FILTERS.filter(([k]) => k === "setup" || k === "dismantle")
    : STAGE_FILTERS;
  const myEventsOn = tickOnly ? showAssigned : true;
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const buildParams = (page: number): string => {
    const p = new URLSearchParams();
    p.set("page", String(page));
    p.set("per_page", String(PMS_PAGE_SIZE));
    if (stageFilter !== "all") {
      if (restrictedCohort && (stageFilter === "setup" || stageFilter === "dismantle")) {
        p.set("phase", stageFilter);
      } else {
        p.set("stage", stageFilter);
      }
    }
    if (debouncedQ) p.set("search", debouncedQ);
    if (showAssigned) p.set("assigned_to_me", "1");
    if (myPendingOn) p.set("my_pending", "1");
    return p.toString();
  };
  const listQ = useInfiniteQuery({
    queryKey: ["mobile-pms-list-paged", stageFilter, debouncedQ, showAssigned, myPendingOn],
    queryFn: ({ pageParam, signal }) => api.get<ListResponse>(`/api/projects?${buildParams(pageParam)}`, { signal }),
    initialPageParam: 1,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + (p.data?.length ?? p.projects?.length ?? p.rows?.length ?? 0), 0);
      return loaded < (last.total ?? 0) ? pages.length + 1 : undefined;
    },
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const {
    data, isFetching, isPlaceholderData, fetchNextPage, hasNextPage, isFetchingNextPage,
  } = listQ;
  const listRead = readStateOf(listQ);
  const rows = useMemo(
    () => data?.pages.flatMap((p) => p.data ?? p.projects ?? p.rows ?? []) ?? [],
    [data],
  );
  const totalCount = data?.pages[0]?.total ?? 0;
  const restoredScroll = useRef(false);
  useEffect(() => {
    if (restoredScroll.current || !scrollMemory?.current || rows.length === 0) return;
    restoredScroll.current = true;
    scrollRef.current?.scrollTo(0, scrollMemory.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);
  const searchTransition = useSearchResultTransition({
    inputTerm: q,
    requestTerm: debouncedQ,
    isFetching,
    isPlaceholderData,
    hasData: data !== undefined,
    hasError: listRead.failed,
  });
  const visibleRows = searchTransition.resultsAreStale ? [] : rows;

  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || !hasNextPage) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { root: scrollRef.current, rootMargin: "0px 0px 600px 0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, rows.length]);

  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {onBack && (
              <span onClick={onBack} role="button" aria-label="Back" style={{ fontSize: 22, lineHeight: 1, color: "var(--brand)", cursor: "pointer" }}>‹</span>
            )}
            <div>
              <div className="eyebrow">PMS</div>
              <div className="scr-title">Projects</div>
            </div>
          </div>
          <span style={{ marginLeft: "auto" }}><FullPageButton to="/projects?view=list" /></span>
          {/* New event (owner 2026-07-31) — same gate as the desktop button:
              the "Can open projects" tick, which the backend re-checks. */}
          {canCreateEvent(user) && (
            <button
              className="tinybtn"
              style={{ marginLeft: "auto", background: "var(--brand)", borderColor: "var(--brand)", color: "#fff", fontWeight: 700 }}
              onClick={() => setCreating(true)}
            >
              + New
            </button>
          )}
        </div>
        <div className="hdr-row" style={{ marginTop: 11 }}>
          <div className="searchbar">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--hz-dk-ink-soft, #9aa093)" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search project · venue" />
          </div>
          <SearchProgress active={searchTransition.isSearching} label="Searching…" />
        </div>
        <div className="chips" style={{ marginTop: 11 }}>
          <button
            onClick={() => setMyPendingOn(!myPendingOn)}
            className={myPendingOn ? "chip on" : "chip"}
          >
            My pending
          </button>
          {(tickOnly || restrictedCohort) && (
            <button
              onClick={() => { if (tickOnly) setAssignedOnly(!showAssigned); }}
              className={myEventsOn ? "chip on" : "chip"}
              style={myEventsOn ? undefined : { borderColor: "var(--hz-dk-primary-line, #bcdcd7)", color: "var(--hz-c-primary)" }}
            >
              My events
            </button>
          )}
          {visibleStageFilters.map(([k, label]) => (
            <button key={k} onClick={() => setStageFilter(k)} className={stageFilter === k ? "chip on" : "chip"}>{label}</button>
          ))}
        </div>
      </header>

      <div ref={scrollRef} className="scroll" style={{ padding: 14, paddingBottom: 120 }} onScroll={(e) => { if (scrollMemory) scrollMemory.current = e.currentTarget.scrollTop; }}>

        {listRead.loading && <div style={{ textAlign: "center", color: "var(--hz-c-ink-soft)", fontSize: 12, padding: "26px 0" }}>Loading…</div>}
        {listRead.failed && <div style={{ textAlign: "center", fontSize: 12, padding: "26px 0" }}><PhoneRetry text="Couldn't load projects." retrying={listRead.retrying} onRetry={listRead.retry} /></div>}
        {!listRead.loading && !listRead.failed && myPendingOn && rows.length === 0 && (
          <div style={{ textAlign: "center", padding: "26px 0" }}>
            <div style={{ color: "var(--hz-c-ink-soft)", fontSize: 12 }}>Nothing pending on your side.</div>
            <button className="tinybtn" style={{ marginTop: 10 }} onClick={() => setMyPendingOn(false)}>Show all events</button>
          </div>
        )}
        {!listRead.loading && !listRead.failed && !myPendingOn && showAssigned && rows.length === 0 && (
          <div style={{ textAlign: "center", padding: "26px 0" }}>
            <div style={{ color: "var(--hz-c-ink-soft)", fontSize: 12 }}>No events assigned to you{stageFilter !== "all" || debouncedQ ? " match these filters" : " yet"}.</div>
            <button className="tinybtn" style={{ marginTop: 10 }} onClick={() => setAssignedOnly(false)}>Show all events</button>
          </div>
        )}
        {!listRead.loading && !listRead.failed && (
          <>
            {visibleRows.length > 0 && (
              <MobileVirtualList
                items={visibleRows}
                getKey={(r) => r.id}
                estimateHeight={108}
                renderItem={(r) => {
              const s = (r.stage ?? "").toLowerCase();
              const dimmed = s === "cancelled" || s === "closed";
              const where = r.venue || r.state || null;
              const dates = [dm(r.start_date), dm(r.end_date)].join(" – ");
              return (
                <div key={r.id} onClick={() => onOpen(r.id)} className="card" style={{ cursor: "pointer", ...(dimmed ? { opacity: 0.55, filter: "grayscale(.5)" } : null) }}>
                  <div className="card-b" style={{ padding: "12px 13px" }}>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: 800, color: "var(--ink)", lineHeight: 1.3 }}><SoloSafeName p={r} /></span>
                      {salesList ? (
                        (r.sales_tasks_total ?? 0) > 0 ? (
                          <span
                            className="spill"
                            style={{ flex: "none", background: STAGE_TINT.open.bg, color: STAGE_TINT.open.fg, border: "none" }}
                            title={`Your tasks · ${r.sales_tasks_done ?? 0}/${r.sales_tasks_total} done`}
                          >
                            MY TASKS <span style={{ opacity: 0.6 }}>{r.sales_tasks_done ?? 0}/{r.sales_tasks_total}</span>
                          </span>
                        ) : (
                          <StageBadge stage={r.stage} />
                        )
                      ) : (
                        <SectionStageBadge row={r} />
                      )}
                    </div>
                    {(r.brand || where) && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                        {r.brand && <ListChip>{r.brand}</ListChip>}
                        {where && <ListChip>{where}</ListChip>}
                      </div>
                    )}
                    {!!(r as any).my_pending_titles && (
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                        {String((r as any).my_pending_titles).split("|").map((t: string) => (
                          <span key={t} className="rbadge" style={{ background: "var(--hz-dk-warning-bg, #fdf1e3)", color: "var(--hz-c-accent)" }}>
                            ⏳ {t}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--hz-dk-border-subtle, #f0f1ed)" }}>
                      <span className="tnum" style={{ flex: 1, minWidth: 0, fontSize: 11, color: "var(--mut)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {dates}{r.pic_name ? <> · PIC <b style={{ color: "var(--hz-c-ink-secondary)" }}>{r.pic_name}</b></> : ""}
                      </span>
                      {salesList
                        ? (r.sales_tasks_total ?? 0) > 0 && (
                            <MiniProgress pct={(100 * (r.sales_tasks_done ?? 0)) / (r.sales_tasks_total as number)} />
                          )
                        : typeof r.progress_pct === "number" && <MiniProgress pct={r.progress_pct} />}
                    </div>
                  </div>
                </div>
              );
                }}
              />
            )}
            {visibleRows.length > 0 && hasNextPage && (
              <div ref={sentinelRef} aria-hidden style={{ height: 1 }} />
            )}
            {visibleRows.length > 0 && isFetchingNextPage && (
              <div style={{ textAlign: "center", padding: "14px 0 2px", fontSize: 11.5, color: "var(--hz-c-ink-soft)" }}>Loading more…</div>
            )}
            {!visibleRows.length && !searchTransition.isSearching && (
              <div className="empty">
                <div className="empty-t">No projects</div>
                <div className="empty-s">No projects match this filter.</div>
              </div>
            )}
          </>
        )}
      </div>
      {creating && (
        <NewProjectSheet
          notify={notify}
          onClose={() => setCreating(false)}
          onCreated={(id) => { setCreating(false); onOpen(id); }}
        />
      )}
    </div>
  );
}

function ProjectDetailView({
  id,
  onBack,
  onCreateSO,
  onCreateCase,
  onCreateProject,
}: {
  id: number;
  onBack: () => void;
  /** Owner 2026-11-09: the right-bottom + FAB on the project detail — a mobile
   *  mirror of the desktop QuickActionsFAB. These callbacks reach into
   *  MobileApp's setScreen (SO, Service) and MobilePMS's own list flag
   *  (Project), so a tap routes to the SAME create screens the rest of the
   *  phone already uses. Each is a required null when absent so the gate check
   *  has only one shape to read. */
  onCreateSO: (() => void) | null;
  onCreateCase: (() => void) | null;
  onCreateProject: (() => void) | null;
}) {
  const { pageAccess, can, user } = useAuth();
  const salesAccess = pageAccess("sales");
  const canLogSale = canLogSalesEntry(salesAccess);
  const canWrite = can("projects.write");
  const canManage = can("projects.manage");
  const canTick = canWrite || can("projects.checklist.tick");

  // Owner 2026-11-09 "letak balik button tu": the + speed-dial on project
  // detail — same three actions as the desktop QuickActionsFAB (New Sales
  // Order / New Service Case / New Project), filtered by the same three
  // gates (quickActionAccess + canCreateEvent). Hidden entirely when nothing
  // is eligible so a view-only cohort doesn't see a dead "+".
  const { canNewSo, canNewCase } = quickActionAccess(user, can, pageAccess);
  const canNewProject = canCreateEvent(user);
  const [quickOpen, setQuickOpen] = useState(false);
  const quickActions = useMemo(() => {
    const list: Array<{ key: "so" | "case" | "project"; label: string; onClick: () => void }> = [];
    if (canNewSo && onCreateSO) list.push({ key: "so", label: "New Sales Order", onClick: onCreateSO });
    if (canNewCase && onCreateCase) list.push({ key: "case", label: "New Service Case", onClick: onCreateCase });
    if (canNewProject && onCreateProject) list.push({ key: "project", label: "New Project", onClick: onCreateProject });
    return list;
  }, [canNewSo, canNewCase, canNewProject, onCreateSO, onCreateCase, onCreateProject]);

  const qc = useQueryClient();
  const confirm = useConfirm();
  const notify = useNotify();
  const prompt = usePrompt();
  const [busy, setBusy] = useState(false);
  // Owner 2026-07-21: the system project code is unreadable at full length —
  // the header meta collapses to one ellipsised line, tap toggles the full string.
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ["mobile-pms-detail", id],
    queryFn: () => api.get<ProjectDetail>(`/api/projects/${id}`),
    staleTime: 15_000,
  });

  const access = readProjectAccess(data);
  const accessUnresolved = projectAccessUnresolved(data);

  // Setup & Dismantle section (crew editor + phase photos) is section-gated by
  // the PMS role (owner 2026-07-15): hidden from every non-director Sales user,
  // even the project's own PIC — single logic layer with the desktop
  // Projects.tsx gate. The backend strips the crew + document rows either way.
  // Computed up here so it can also gate the phase-photos fetch below (off, not
  // hide — no fetch when the section is hidden).
  //
  // Reads the ONE fail-closed reader (auth/projectAccess) — desktop and mobile
  // share that logic layer. The `(data._access?.level ?? "full") === "full"`
  // fallback is gone: it made a MISSING permission payload mean full access.
  const canSetupDismantle = access.canSetupDismantle;

  const { data: photoData } = useQuery({
    queryKey: ["mobile-pms-phase-photos", id],
    queryFn: () => api.get<{ photos: PhasePhoto[] }>(`/api/projects/${id}/phase-photos`),
    staleTime: 15_000,
    // Owner 2026-07-28: the S&D card is view-for-all — every viewer loads the
    // phase photos (the endpoint admits any projects.read holder).
    retry: false,
  });
  const photos = photoData?.photos ?? [];

  const picNames = usePeopleNames("projects", canWrite);
  const picUsers = picNames.people.filter((u) => /sales/i.test(u.department_name ?? ""));

  const salesRepsQ = useQuery({
    queryKey: ["mobile-pms-sales-reps"],
    queryFn: () => api.get<{ data: SalesRepOption[]; others?: StaffOption[] }>(`/api/projects/sales-rep-options`),
    staleTime: 5 * 60_000,
    enabled: canWrite,
    retry: false,
  });
  const salesReps = salesRepsQ.data?.data ?? [];
  /* Owner 2026-10-19: staff in other departments who stand at fairs (Lim,
     Nancy, Syasya) — picked here, they join the Sales Team roster. */
  const salesStaff = salesRepsQ.data?.others ?? [];

  const fleetQ = useQuery({
    queryKey: ["mobile-pms-fleet"],
    queryFn: () => api.get<{ data: FleetStaff[] }>(`/api/fleet/staff`),
    staleTime: 5 * 60_000,
    enabled: canWrite && canSetupDismantle,
    retry: false,
  });
  const drivers = useMemo(
    () => (fleetQ.data?.data ?? []).filter((s) => (s.role_name ?? "").toLowerCase() === "driver"),
    [fleetQ.data],
  );

  const mayReadLorries = useMayReadScmArea("scm.transportation.drivers");
  const lorriesQ = useQuery({
    queryKey: ["mobile-pms-lorries"],
    queryFn: () => api.get<{ lorries: Lorry[] }>(`/api/scm/lorries`),
    staleTime: 5 * 60_000,
    enabled: canWrite && canSetupDismantle && mayReadLorries,
    retry: false,
  });
  const lorries = lorriesQ.data?.lorries ?? [];

  const { reload: reloadNotifications } = useNotifications();
  useEffect(() => {
    api.post(`/api/projects/${id}/read`).then(() => reloadNotifications()).catch(() => {});
  }, [id, reloadNotifications]);

  const reload = () => {
    void qc.invalidateQueries({ queryKey: ["mobile-pms-detail", id] });
    void qc.invalidateQueries({ queryKey: ["mobile-pms-list-paged"] });
  };
  const reloadPhotos = () => qc.invalidateQueries({ queryKey: ["mobile-pms-phase-photos", id] });

  // Two-stage defect triage (owner 2026-08-07; state split 2026-08-11):
  // canReview = THIS project's state reviewer — Nancy (Ops Exec role) for the
  // region states, Shukor (Storekeeper Supervisor position) for the rest;
  // admin always. canPurchase = purchaser (Sim/Farra) / BD / admin closes an
  // escalated (Replace) defect. Mirrors desktop.
  const defectActionsValue = useMemo(
    () => ({
      actions: (((data as any)?.checklist_attachment_actions ?? []) as AttachmentAction[]),
      canReview: canReviewDefect(user, (data as any)?.project?.state ?? null),
      canPurchase: canPurchaseDefect(user),
      reload,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, user],
  );

  const patchProject = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await api.patch<{ shifted_tasks?: number; delta_days?: number }>(`/api/projects/${id}`, body);
      reload();
      if (res?.shifted_tasks && res.shifted_tasks > 0) {
        const days = res.delta_days ?? 0;
        await notify({
          title: "Saved",
          body: `Shifted ${res.shifted_tasks} task${res.shifted_tasks === 1 ? "" : "s"} ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days > 0 ? "forward" : "back"}.`,
        });
      }
      return true;
    } catch (e) {
      await notify({ title: "Save failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const p = data?.project; const soloMasked = isSoloMasked(p ?? { name: "" }, useCanSeeSoloOrganizer()); // solo organizer: the Can open projects tick only (owner 2026-09-18)
  const archived = !!p?.archived_at;
  const financeVisible = access.canFinancial && !!data?.finance;
  // ── Mobile role-based checklist visibility (owner 2026-07-16) ──────────────
  // Gate specific items/sections by the viewer's org role. Keyed off stable org
  // fields (position_name / department_name / role_name), mirroring
  // salesAccess.ts. "mgt" = Management department or a director position; "BD" =
  // the BD Exec role; owner = the `*` wildcard.
  const _pos = (user?.position_name ?? "").trim();
  const _dept = (user?.department_name ?? "").trim();
  const _roleName = (user?.role_name ?? "").trim();
  const isOwnerAdmin = !!user?.permissions?.includes("*");
  const isDirectorPos = capability(user, "org.director");
  const isMgt = isOwnerAdmin || isDirectorPos || /^management$/i.test(_dept);
  const isBD = /bd\s*exec|business\s*develop/i.test(_roleName);
  const isDriverCrew = /\b(Driver|Helper)\b/i.test(_pos);
  // Owner 2026-08-28: the admin-created "Warehouse Crew KL" position (mixed
  // Helper + Storekeeper roles) rides the storekeeper arm of every crew gate.
  const isStorekeeper = /storekeeper/i.test(_pos) || /^warehouse crew/i.test(_pos);
  const isLogistic = /logistic/i.test(_pos);
  // Purchasers are matched by POSITION OR ROLE — the live purchasers (Farra,
  // Sim) hold the Purchaser ROLE on an "Operation Executive" position, so a
  // position-only test missed the actual purchasing staff (owner 2026-07-23).
  const isPurchaser = /purchas|procurement/i.test(_pos) || /purchas/i.test(_roleName);
  const isSalesStaff = /sales/i.test(_dept) || /^sales/i.test(_pos);
  const seeAllTasks = isOwnerAdmin || isMgt || isBD;
  // Field/sales cohort (owner 2026-07-16): driver, helper, storekeeper, sales
  // executive/manager get a SIMPLIFIED mobile view — Project + Team + OPERATION
  // tasks + the Floor Plans & Setup/Dismantle cards; the pipeline bar, payment
  // card, and the payment/closeout/booth/setup-dismantle-docs/expo tasklist
  // sections are hidden.
  const isSalesExecMgr = isSalesStaff && !isMgt;
  const cohort5 = isDriverCrew || isStorekeeper || isSalesExecMgr;
  const canViewSales = salesAccess !== "none" || isSalesStaff || isDirectorPos;
  const billsQ = useMobileProjectSalesBills(id, canViewSales);
  const notOpenedByRep = notOpenedByRepId(billsQ.data?.persons ?? []);
  // ── Owner 2026-07-23 card respec — the remaining two cohorts go card-based ──
  // cohortMgmt = management dept / directors / owner / BD; cohortOps = the
  // office/ops staff left over (Nancy, Farra, Sim, Syu, Syasya, logistic
  // admins, purchasers…). Field staff (cohort5: sales exec/mgr, driver,
  // helper, storekeeper) keep their existing card views untouched.
  const cohortMgmt = isMgt || isBD;
  // Purchasers (Sim, Farra) get their OWN minimal view (owner 2026-07-23):
  // Team + a three-tile S&D documents card + the floorplan card (display,
  // 3D/2D, stock records with edit). Everything else is removed for them,
  // so they sit outside the generic ops cohort.
  const isPurchaserView = isPurchaser && !cohortMgmt && !cohort5;
  const cohortOps = !cohort5 && !cohortMgmt && !isSalesStaff && !isPurchaserView;
  const isWeisiangDev = user?.id === 4;
  const isKingsley = user?.id === 44;
  // Ummu (id 7) — owner 2026-09-30: upload + edit on the mobile doc cards.
  // Her BD Exec role already lands her in isBD, but the grant is pinned to the
  // stable id so a role rename can't silently drop it.
  const isUmmu = user?.id === 7;
  const isFinanceRole = /finance/i.test(_roleName) || /^finance manager$/i.test(_pos);
  const isSalesDirectorPos = /^sales\s*director$/i.test(_pos);
  const canBdEdit = isOwnerAdmin || isBD || isWeisiangDev || isUmmu;
  const canContractEdit = canBdEdit || isKingsley;
  const financeRoleAllowed = isOwnerAdmin || isBD || isWeisiangDev || isFinanceRole || isSalesDirectorPos;
  const financeCanEdit = isOwnerAdmin || isBD || isWeisiangDev || isFinanceRole;
  const cohortHiddenSection = (name: string) =>
    /payment|closeout|booth layout|setup\s*&?\s*dismantle documents|expo map/i.test(name);
  const sectionNameById = new Map((data?.sections ?? []).map((s) => [s.id, s.name] as const));
  const sdSectionIds = new Set(
    (data?.sections ?? []).filter((s) => /setup\s*&?\s*dismantle/i.test(s.name)).map((s) => s.id)
  );
  const itemHidden = (it: ChecklistItem): boolean => {
    const title = (it.title ?? "").trim().toLowerCase();
    const label = (it.role_label ?? "").trim().toUpperCase();
    if (/^filled\s*floor\s*plan/.test(title)) return true;
    // Field/sales cohort: whole tasklist sections removed (kept: OPERATION etc.).
    // Owner 2026-07-16 (2nd pass): sales executives/managers must still get
    // their OWN deliverables — anything badged SALES PIC (Setup Image, Defect
    // List, Filled Floorplan) stays visible for them in every section; the rest
    // of the simplified view is unchanged.
    if (cohort5 && cohortHiddenSection(sectionNameById.get(it.section_id ?? -1) ?? "")) {
      if (!(isSalesExecMgr && label === "SALES PIC")) return true;
    }
    if (title.startsWith("license") || title.startsWith("stamp duty")) return !seeAllTasks;
    if (title.startsWith("weekend")) return isDriverCrew || isLogistic || isPurchaser;
    if (it.section_id != null && sdSectionIds.has(it.section_id)) {
      if (seeAllTasks) return false;
      // includes(): a combined badge ("SALES PIC & DRIVER" — the Defect List
      // Setup/Dismantle pair, owner 2026-07-29) shows to every listed role.
      if (isDriverCrew || isStorekeeper) return !label.includes("DRIVER");
      if (isPurchaser) return label !== "PURCHASER";
      if (isLogistic) return !(label.includes("SALES PIC") || label.includes("DRIVER"));
      if (isSalesStaff) return !label.includes("SALES PIC");
      return false;
    }
    return false;
  };
  const visibleChecklist = (data?.checklist ?? []).filter((it) => !itemHidden(it));
  // Owner 2026-09-15 ("nk ada display floorplan and stock out saja"): crew —
  // driver/helper/storekeeper — keep ONLY the Display tile + stock records;
  // 3D/2D/Unfilled/Filled all go (supersedes the 2026-07-21 Filled-only hide).
  const crewPlanView = isDriverCrew || isStorekeeper;
  // Owner 2026-07-23: the Unfilled/Filled floorplan tiles are for sales,
  // sales director, management and BD only — the ops/office cohort keeps the
  // card (Display tile, 3D/2D design, stock records) without them.
  const hidePlanTiles = cohortOps || isPurchaserView;

  // ── Owner 2026-07-23 card respec — tile sets for the two new cohorts ──
  // Ops/office: view & download only (no Contract/Payment cards, no License /
  // Weekend Activity / Stamp Duty); purchasers keep edit on their two docs.
  const opsOperationTiles: DocTile[] = [
    { label: "Permit", match: /permit/i, readOnly: true },
    { label: "Decoration", match: /^deco/i, readOnly: true, remarkWithFiles: true },
  ];
  const opsSdTiles: DocTile[] = [
    { label: "Setup Image (Driver)", match: /^setup image/i, driverOnly: true, readOnly: true },
    { label: "Setup Image (Sales PIC)", match: /^setup image/i, salesPicOnly: true, readOnly: true },
    ...(defectActionsValue.canReview ? [] : [
      { label: "Defect Item Setup", match: /^defect (list|item) setup/i, readOnly: true },
      { label: "Defect Item Dismantle", match: /^defect (list|item) dismantle/i, readOnly: true },
    ]),
    { label: "Dismantle Image", match: /^dismantle image/i, readOnly: true },
  ];
  const purchaserSdTiles: DocTile[] = [
    { label: "Defect Item Setup", match: /^defect (list|item) setup/i, readOnly: true },
    { label: "Defect Item Dismantle", match: /^defect (list|item) dismantle/i, readOnly: true },
    { label: "Exchange List", match: /^exchange list/i },
    { label: "Stock In Transfer Record", match: /^stock in transfer/i },
  ];
  const mgmtContractTiles: DocTile[] = [
    { label: "Agreement / Quotation", match: /^agreement/i, readOnly: !canContractEdit, fullWidth: true },
  ];
  // Arrangement per the owner's 2026-07-23 sketch.
  const mgmtOperationTiles: DocTile[] = [
    ...(canBdEdit ? [{ label: "License", match: /^license/i }] : []),
    // Owner 2026-07-28: Stamp Duty is hidden from the Sales Director view
    // (sales staff never had it); mgt/BD/owner keep the tile.
    ...(isSalesDirectorPos ? [] : [{ label: "Stamp Duty", match: /^stamp duty/i, readOnly: !canBdEdit }]),
    { label: "Permit", match: /permit/i, readOnly: !canBdEdit, fullWidth: true, mediaH: 108 },
    { label: "Weekend Activity", match: /^weekend/i, remarkTile: true, readOnly: !canBdEdit },
    { label: "Decoration", match: /^deco/i, readOnly: !canBdEdit, remarkWithFiles: true },
  ];
  const mgmtPaymentTiles: DocTile[] = [
    { label: "Rental Payment", match: /^rental payment/i, readOnly: !canBdEdit },
    { label: "Security Deposit", match: /^security deposit/i, readOnly: !canBdEdit },
  ];
  const mgmtSdTiles: DocTile[] = [
    { label: "Setup Image (Driver)", match: /^setup image/i, driverOnly: true, readOnly: !canBdEdit },
    { label: "Setup Image (Sales PIC)", match: /^setup image/i, salesPicOnly: true, readOnly: !canBdEdit },
    { label: "Defect Item Setup", match: /^defect (list|item) setup/i, readOnly: !canBdEdit },
    { label: "Defect Item Dismantle", match: /^defect (list|item) dismantle/i, readOnly: !canBdEdit },
    { label: "Exchange List", match: /^exchange list/i, readOnly: !canBdEdit },
    { label: "Dismantle Image", match: /^dismantle image/i, readOnly: !canBdEdit },
    // Owner 2026-07-31: HALF tile (8 tiles = even count), beside Dismantle Image.
    { label: "Stock In Transfer Record", match: /^stock in transfer/i, readOnly: !canBdEdit },
  ];
  // Owner 2026-07-18: PIC assignment AND Sales-Attending assignment are open to
  // EVERYONE holding projects.write EXCEPT the Sales Director — same single
  // logic layer as the desktop ProjectTeamSection (canAssignPeople). This
  // SUPERSEDES the old director/logistics (pms.canEdit) + own-PIC gates on these
  // two pickers. Sales Director matched by EXACT normalised name
  // (isSalesDirectorUser), never a \b substring, so a free-text rename can't
  // drift the block. Backend re-enforces the same rule (PATCH pic_id +
  // POST/DELETE sales-attendees); this is UX/defence-in-depth only.
  // Owner 2026-07-21: the Sales-Director assignment block is reversed (backend
  // gates already open) — projects.write is enough to assign PIC + attending.
  const canAssignPeople = canWrite;
  const canEditTeam = canAssignPeople;
  const canEditAttending = canAssignPeople;
  const picPhone = formatPhone(p?.pic_phone);

  return (
    <DefectActionsCtx.Provider value={defectActionsValue}>
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr" style={{ background: "var(--ink-dark)", borderBottom: "none" }}>
        <div className="hdr-row" style={{ marginBottom: 10, gap: 7 }}>
          <button className="back" onClick={onBack} aria-label="Back to list" style={{ color: "#d8a85a" }}>
            <span className="chev">‹</span> Projects
          </button>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <FullPageButton to={`/projects/${id}`} />
            {p && canManage && (
              <button
                className="tinybtn"
                disabled={busy}
                style={{ background: "rgba(255,255,255,.08)", borderColor: "rgba(231,234,228,.18)", color: "#e7eae4" }}
                onClick={async () => {
                  if (archived) {
                    setBusy(true);
                    try {
                      await api.post(`/api/projects/${id}/unarchive`);
                      reload();
                    } catch (e) {
                      await notify({ title: "Restore failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
                    } finally { setBusy(false); }
                    return;
                  }
                  if (!(await confirm({ title: "Archive this project?", confirmLabel: "Archive", danger: true }))) return;
                  setBusy(true);
                  try {
                    await api.post(`/api/projects/${id}/archive`);
                    reload();
                  } catch (e) {
                    await notify({ title: "Archive failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
                  } finally { setBusy(false); }
                }}
              >
                {archived ? "Restore" : "Archive"}
              </button>
            )}
            {/* Owner 2026-07-20: project-level edits (status + Edit here)
                require the PMS EDIT section — sales roles (pms.canEdit=false)
                get the read-only badge instead. The status is the ONE control an
                archived project withholds, as on the desktop (docs/bugs/0893). */}
            {p && canWrite && access.canEdit && !archived && (
              <select
                value={p.status ?? ""}
                disabled={busy}
                onChange={(e) => { void patchProject({ status: e.target.value }); }}
                className="tinybtn"
                style={{ background: "rgba(216,168,90,.16)", borderColor: "rgba(216,168,90,.4)", color: "#d8a85a" }}
                aria-label="Change status"
              >
                {PROJECT_STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            )}
            {/* Edit lived on the (removed) Project card's summary — the card
                is gone (owner 2026-07-22: header carries all its info), so the
                editor moved up here. Owner 2026-09-21: it opens a single sheet
                with every field on screen (name, booth, venue, organizer, both
                dates) — the old back-to-back prompts ended the moment any one was
                dismissed, so the operator never reached the date fields. Same
                gate, same fields, same PATCH. `soloMasked` still drops name +
                organizer for a user who may not see a solo event's organizer
                (owner 2026-09-18), exactly as the old prompt flow did. */}
            {p && canWrite && access.canEdit && (
              <button
                className="tinybtn"
                disabled={busy}
                aria-label="Edit project"
                style={{ background: "rgba(255,255,255,.08)", borderColor: "rgba(231,234,228,.18)", color: "#e7eae4" }}
                onClick={() => { if (!busy) setEditOpen(true); }}
              >
                Edit
              </button>
            )}
          </div>
        </div>
        {/* Title block — owner's 2026-07-22 header mockup, all users: stage
            badge on its own line under the back row (lowercase), then the
            title-cased project name, then a dates | booth line, then the
            system-code line (code only, single-line ellipsis, tap-to-expand).
            This header is the ONLY place for project facts now — the Project
            info card below was removed the same day (its brand/organizer/venue
            rows repeated what the title already says). */}
        {p && (
          <div style={{ marginTop: 8 }}>
            <StageBadge stage={p.stage} lower />
          </div>
        )}
        <div style={{ fontSize: 16, fontWeight: 800, color: "#fff", lineHeight: 1.3, marginTop: 7 }}><SoloSafeName p={p} format={titleCaseName} /></div>
        {p && (
          <div className="money" style={{ fontSize: 12.5, fontWeight: 700, color: "#e7eae4", marginTop: 5 }}>
            {dm(p.start_date)} – {dm(p.end_date)}
            {p.booth_no ? (
              <>
                <span style={{ color: "#5c6156", fontWeight: 400, margin: "0 7px" }}>|</span>
                Booth {p.booth_no}
              </>
            ) : null}
          </div>
        )}
        <div
          role="button"
          aria-label="Project code"
          aria-expanded={metaExpanded}
          onClick={() => setMetaExpanded((v) => !v)}
          style={{
            fontSize: 11.5, color: "#8c968a", marginTop: 5,
            ...(metaExpanded
              ? { whiteSpace: "normal" as const, wordBreak: "break-all" as const }
              : { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }),
          }}
        >
          {p?.code || "—"}
        </div>
      </header>

      {p && canWrite && access.canEdit && editOpen && (
        <EditProjectSheet
          project={p}
          busy={busy}
          hideNameOrganizer={soloMasked}
          onClose={() => setEditOpen(false)}
          onSave={patchProject}
        />
      )}

      <div className="scroll" style={{ padding: 14, paddingBottom: 120 }}>
        {isLoading && <div style={{ textAlign: "center", color: "var(--hz-c-ink-soft)", fontSize: 12, padding: "26px 0" }}>Loading…</div>}
        {error && <div style={{ textAlign: "center", color: "var(--hz-c-err)", fontSize: 12, padding: "26px 0" }}>Couldn't load this project.</div>}

        {!isLoading && !error && data && p && (
          <>
            {accessUnresolved && (
              <div
                role="alert"
                style={{
                  border: "1px solid var(--hz-c-err)", borderRadius: 8, padding: "10px 12px",
                  marginBottom: 12, fontSize: 12, lineHeight: 1.45, color: "var(--hz-c-err)",
                  background: "rgba(178,58,58,0.06)",
                }}
              >
                We couldn't load your permissions for this project, so some sections
                are hidden. This is a system problem, not a restriction on your
                account — please reload, and tell IT if it persists.
              </div>
            )}

            {/* stage pipeline (design "Pipeline" card) — owner 2026-07-23:
                removed for the ops/office AND management cohorts too (was
                already hidden from the field/sales cohort and the owner), so
                no mobile cohort renders it any more. */}
            {!cohort5 && !isOwnerAdmin && !cohortMgmt && !cohortOps && !isPurchaserView && <StagePipeline startDate={p.start_date} checklist={data.checklist} setupCrew={p.setup_crew ?? null} setupStartAt={p.setup_start_at ?? null} />}

            {/* The Project info card (Venue / Organizer / Branding rows) is
                GONE — owner 2026-07-22: the header already carries all of it
                (title = "State [Brand] Organizer @ Venue", plus the
                dates | booth line), so the card was pure repetition. Its Edit
                button moved into the header controls row. */}

            <details className="pacc" open>
              <summary>
                <span className="psec-t">Team</span>
                <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
              </summary>
              <div className="pbody">
                {canEditTeam ? (
                  <>
                    <label className="fld" style={{ marginBottom: picPhone ? 4 : 10 }}>
                      <span className="fld-l">PIC</span>
                      <select
                        className="fld-i"
                        style={{ fontWeight: p.pic_id != null ? 700 : 400 }}
                        disabled={busy}
                        value={p.pic_id ?? ""}
                        onChange={(e) => { const v = e.target.value; void patchProject({ pic_id: v ? parseInt(v, 10) : null }); }}
                      >
                        <option value="">— unassigned —</option>
                        {p.pic_id != null && p.pic_name && !picUsers.some((u) => u.id === p.pic_id) && (
                          <option value={p.pic_id}>{p.pic_name} (not on your list)</option>
                        )}
                        {picUsers.map((u) => (
                          <option key={u.id} value={u.id}>{u.name}</option>
                        ))}
                      </select>
                    </label>
                    {picPhone && (
                      <a href={`tel:${(p.pic_phone || "").replace(/[^\d+]/g, "")}`} style={{ display: "block", marginBottom: 10, fontSize: 13, fontWeight: 600, color: "var(--hz-dk-ink-muted, #6b6f63)", textDecoration: "none" }}>
                        📞 {picPhone}
                      </a>
                    )}
                  </>
                ) : (
                  <div className="pgrid2" style={{ marginBottom: 10 }}>
                    <div style={{ gridColumn: "1 / -1" }}>
                      <div className="pkv-l">PIC</div>
                      <div className="pkv-v">
                        {p.pic_name || "—"}
                        {picPhone && <span style={{ color: "var(--hz-dk-ink-muted, #6b6f63)", fontWeight: 600 }}> · {picPhone}</span>}
                      </div>
                    </div>
                  </div>
                )}
                <SalesAttending
                  projectId={id}
                  attendees={data.sales_attendees ?? []}
                  options={salesReps}
                  others={salesStaff}
                  notOpenedByRep={notOpenedByRep}
                  canWrite={canEditAttending}
                  busy={busy}
                  setBusy={setBusy}
                  notify={notify}
                  confirm={confirm}
                  reload={reload}
                />
                {/* Agreement / Quotation — owner 2026-09-30: inside the Team
                    card, AFTER Sales Attending ("sales attending supposed
                    below PIC"), so the card reads PIC → Sales attending →
                    Quotation. Same visibility tier as the old Contract card
                    (owner / BD / weisiang / Ummu / Kingsley). */}
                {cohortMgmt && canContractEdit && (
                  <div style={{ marginTop: 10 }}>
                    <SalesDocsCard
                      bare
                      tiles={mgmtContractTiles}
                      showRoleTags
                      checklist={data.checklist}
                      attachments={data.checklist_attachments}
                      canTick={canTick}
                      busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
                    />
                  </div>
                )}
              </div>
            </details>

            {/* tasklist — REMOVED for the sales cohort (owner 2026-07-17), for
                crew (owner 2026-07-21), and now for the ops/office AND
                management cohorts too (owner 2026-07-23 card respec): every
                mobile cohort's deliverables live in doc-tile cards. The row
                list only renders for a user matching NO cohort (a safety
                fallback that shouldn't occur in practice). */}
            {!isSalesExecMgr && !(isDriverCrew || isStorekeeper) && !cohortOps && !cohortMgmt && !isPurchaserView && <TasklistSectionView
              sections={data.sections}
              items={visibleChecklist}
              progress={data.section_progress}
              attachments={data.checklist_attachments}
              projectStart={p.start_date}
              projectEnd={p.end_date}
              canTick={canTick}
              can={can}
              busy={busy}
              setBusy={setBusy}
              notify={notify}
              prompt={prompt}
              projectId={id}
              reload={reload}
              lastEventExpoMap={data.last_event_expo_map ?? null}
            />}

            {/* setup & dismantle (logistic) — FIELD cohort position (sales/
                crew keep it up here, above their doc cards). For the ops +
                management cohorts it renders further down instead, between
                Operation and S&D documents (owner 2026-07-23 order). Owner
                2026-07-17: Sales may VIEW it (crew + dates) but stay
                read-only, since PIC/SALES lack the PMS "EDIT" section. */}
            {cohort5 && !isPurchaserView && (
              <SetupDismantle
                projectId={id}
                project={p}
                photos={photos}
                drivers={drivers}
                lorries={lorries}
                canWrite={canWrite && access.canEdit}
                /* Crew manage the setup/dismantle photos (owner 2026-07-21);
                   the backend re-gates on being crewed on the phase. */
                canPhoto={(isDriverCrew || isStorekeeper)}
                /* Schedule reference (owner 2026-07-29): hidden from all —
                   logistic views/downloads, the BD/owner tier (canBdEdit:
                   owner/BD/weisiang) uploads/removes. */
                canScheduleView={isLogistic || canBdEdit}
                canScheduleEdit={canBdEdit}
                busy={busy}
                setBusy={setBusy}
                patchProject={patchProject}
                notify={notify}
                reloadPhotos={reloadPhotos}
                confirm={confirm}
                prompt={prompt}
              />
            )}

            {/* Setup & Dismantle documents as TILES (owner 2026-07-17) — the
                sales cohort's six deliverables in the Floor-Plans card style.
                The tasklist rows stay; this is the visual hub on top. */}
            {isSalesStaff && !isMgt && (
              <SalesDocsCard
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy}
                setBusy={setBusy}
                notify={notify}
                prompt={prompt}
                confirm={confirm}
                reload={reload}
              />
            )}

            {/* Crew doc tiles (owner 2026-07-21 v2) — replaces the crew's
                tasklist rows; photo work lives in Setup & Dismantle. */}
            {(isDriverCrew || isStorekeeper) && (
              <SalesDocsCard
                tiles={defectActionsValue.canReview
                  ? CREW_DOC_TILES.filter((t) => !/^defect/i.test(t.label))
                  : CREW_DOC_TILES}
                title="Event documents"
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy}
                setBusy={setBusy}
                notify={notify}
                prompt={prompt}
                confirm={confirm}
                reload={reload}
              />
            )}

            {/* Defect list — the state reviewer's own card (owner 2026-09-15):
                per-photo Done/Replace for Shukor / Nancy. See the guide.
                NOT for the mgmt cohort (owner 2026-09-30 "no upload button"):
                admin matches canReview too, and this read-only card rendered
                BESIDE their editable defect tiles in the S&D documents card —
                the duplicate without an upload path read as a missing button.
                Their own tiles carry Done/Replace as well, so nothing is lost. */}
            {defectActionsValue.canReview && !cohortMgmt && (
              <SalesDocsCard
                tiles={DEFECT_REVIEW_TILES}
                title="Defect list"
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
              />
            )}

            {/* Purchaser view (owner 2026-07-23, Sim & Farra): ONLY Team +
                these three S&D tiles + the floorplan card below. */}
            {isPurchaserView && (
              <SalesDocsCard
                tiles={purchaserSdTiles}
                title="Setup & Dismantle documents"
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
              />
            )}

            {/* Owner's 2026-07-23 section order for the office cohorts:
                TEAM → CONTRACT → PAYMENT → OPERATION → S&D LOGISTIC →
                S&D DOCUMENTS → FLOORPLANS → SALES → P&L. */}
            {cohortMgmt && (
              <>
                {/* Contract card moved INTO the Team card, under the PIC name
                    (owner 2026-09-30). */}
                {/* Owner 2026-07-28: the PAYMENT card is hidden from the Sales
                    Director view (sales staff never see it either). */}
                {!isSalesDirectorPos && (
                  <SalesDocsCard
                    tiles={mgmtPaymentTiles}
                    showRoleTags
                    title="Payment"
                    checklist={data.checklist}
                    attachments={data.checklist_attachments}
                    canTick={canTick}
                    busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
                  />
                )}
                <SalesDocsCard
                  tiles={mgmtOperationTiles}
                  showRoleTags
                  title="Operation"
                  checklist={data.checklist}
                  attachments={data.checklist_attachments}
                  canTick={canTick}
                  busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
                />
              </>
            )}
            {cohortOps && (
              <SalesDocsCard
                tiles={opsOperationTiles}
                title="Operation"
                showRoleTags={isLogistic}
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
              />
            )}

            {/* setup & dismantle (logistic) — office-cohort position, below
                Operation (owner 2026-07-23). Owner 2026-07-28: view-for-ALL
                users (incl. purchasers and PMS tiers lacking SETUP_DISMANTLE)
                — the backend now sends the schedule/crew data to every
                viewer; editing stays tiered as before. */}
            {!cohort5 && (
              <SetupDismantle
                projectId={id}
                project={p}
                photos={photos}
                drivers={drivers}
                lorries={lorries}
                canWrite={canWrite && access.canEdit}
                canPhoto={(isDriverCrew || isStorekeeper)}
                /* Schedule reference (owner 2026-07-29): hidden from all —
                   logistic views/downloads, the BD/owner tier (canBdEdit:
                   owner/BD/weisiang) uploads/removes. */
                canScheduleView={isLogistic || canBdEdit}
                canScheduleEdit={canBdEdit}
                busy={busy}
                setBusy={setBusy}
                patchProject={patchProject}
                notify={notify}
                reloadPhotos={reloadPhotos}
                confirm={confirm}
                prompt={prompt}
              />
            )}

            {cohortOps && (
              <SalesDocsCard
                tiles={opsSdTiles}
                title="Setup & Dismantle documents"
                showRoleTags={isLogistic}
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
              />
            )}
            {cohortMgmt && (
              <SalesDocsCard
                tiles={mgmtSdTiles}
                showRoleTags
                title="Setup & Dismantle documents"
                checklist={data.checklist}
                attachments={data.checklist_attachments}
                canTick={canTick}
                busy={busy} setBusy={setBusy} notify={notify} prompt={prompt} confirm={confirm} reload={reload}
              />
            )}

            <FloorPlans
              projectId={id}
              stockTransfers={data.stock_transfers}
              attachments={data.attachments}
              checklist={data.checklist}
              checklistAttachments={data.checklist_attachments}
              canWrite={canWrite}
              crewPlanView={crewPlanView}
              hidePlanTiles={hidePlanTiles}
              canStockEdit={isPurchaserView && canTick}
              confirm={confirm}
              busy={busy}
              setBusy={setBusy}
              notify={notify}
              reload={reload}
            />

            {/* Rental & Payment STATUS card removed on mobile (owner 2026-07-20):
                it duplicated the task list's PAYMENT section (Rental Payment +
                Security Deposit), which owner/directors already see there — and it
                wrote projects.payment_status while that pill writes pill_value
                (desynced). Payment status now flows only through the pill; the
                rental AMOUNT + Total Sales are editable in the snapshot below. */}

            {canViewSales && !isPurchaserView && (
              <SalesPanel
                projectId={id}
                incomeLines={data.finance_lines}
                listHidden={!accessUnresolved && !access.canFinancial}
                finalTotalRm={data.finance?.total_sales ?? null}
                bills={billsQ}
                canLogSale={canLogSale}
                busy={busy}
                setBusy={setBusy}
                prompt={prompt}
                notify={notify}
                reload={reload}
              />
            )}

            {/* financial snapshot (finance-gated) — P&L headline + editable
                rental amount + Total Sales lump-sum + cost ledger. Owner
                2026-07-23: view+edit only for owner/BD/weisiang/finance;
                sales directors VIEW only; hidden from everyone else. */}
            {financeVisible && financeRoleAllowed && (
              <FinancialSnapshot
                finance={data.finance!}
                lines={data.finance_lines}
                pnl={data.finance_pnl ?? null}
                forecast={data.finance_forecast ?? null}
                canWrite={canWrite && financeCanEdit}
                busy={busy}
                setBusy={setBusy}
                notify={notify}
                projectId={id}
                reload={reload}
              />
            )}

            {/* Chat — the project's message thread. Owner 2026-11-09 asked for
                this box on mobile so the sales floor can paste the evening
                report without opening the web browser. Read for anyone who can
                see the project; posting gated the same way the server gates
                POST /api/projects/:id/notes (projects.write OR projects.chat).
                Server-side parser (routes/lib/sales-report-bills.ts) picks up
                any bill lines without any extra UI on this phone. */}
            <MobileProjectChat projectId={id} onPosted={reload} />
          </>
        )}
      </div>
      {/* Chat jump button (owner 2026-11-09: "quick button for chat for mobile
          version. easy to find compare need to scroll down"). Fixed bottom-left
          — the owner's green "+ Add" sits bottom-right, so this doesn't fight
          with it — and jumps the page to the Chat panel. Clamped above the
          mobile bottom nav with env(safe-area-inset-bottom) so it clears the
          iOS home indicator. */}
      <button
        type="button"
        aria-label="Jump to chat"
        onClick={() => {
          const el = document.getElementById(MOBILE_PROJECT_CHAT_ID);
          if (!el) return;
          if (el instanceof HTMLDetailsElement) el.open = true;
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
        style={{
          position: "fixed",
          left: 14,
          bottom: "calc(74px + env(safe-area-inset-bottom, 0px))",
          width: 48,
          height: 48,
          borderRadius: "50%",
          background: "var(--hz-c-primary)",
          color: "#fff",
          border: "none",
          boxShadow: "0 4px 14px rgba(17,20,15,.28)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
          zIndex: 30,
        }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      </button>
      {/* Quick-actions "+" speed-dial (owner 2026-11-09 "letak balik button
          tu. asal ko buang"). Right-bottom, so the left-bottom Chat FAB
          above still clears it. One-action operators tap through directly;
          2+ actions open the pills. Hidden when the user has none of the
          three. */}
      {quickActions.length > 0 && (
        <>
          {quickOpen && (
            <div
              onClick={() => setQuickOpen(false)}
              aria-hidden
              style={{ position: "fixed", inset: 0, zIndex: 40 }}
            />
          )}
          {quickOpen && (
            <div
              style={{
                position: "fixed",
                right: 16,
                bottom: "calc(140px + env(safe-area-inset-bottom, 0px))",
                zIndex: 50,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                alignItems: "flex-end",
              }}
            >
              {quickActions.map((a, i) => (
                <button
                  key={a.key}
                  type="button"
                  onClick={() => { setQuickOpen(false); a.onClick(); }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    background: i === 0 ? "var(--hz-c-primary)" : "var(--hz-c-surface)",
                    color: i === 0 ? "#fff" : "var(--hz-c-ink-secondary)",
                    border: i === 0 ? "none" : "1px solid var(--hz-c-border)",
                    borderRadius: 22,
                    padding: "9px 14px",
                    boxShadow: "0 4px 12px rgba(17,20,15,.18)",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {a.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            aria-label={quickActions.length === 1 ? quickActions[0].label : quickOpen ? "Close quick actions" : "Quick actions"}
            onClick={() => {
              if (quickActions.length === 1) { quickActions[0].onClick(); return; }
              setQuickOpen((o) => !o);
            }}
            style={{
              position: "fixed",
              right: 16,
              bottom: "calc(74px + env(safe-area-inset-bottom, 0px))",
              width: 56,
              height: 56,
              borderRadius: "50%",
              background: "var(--hz-c-primary)",
              color: "#fff",
              border: "none",
              boxShadow: "0 6px 18px rgba(17,20,15,.3)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              zIndex: 50,
              transform: quickOpen ? "rotate(45deg)" : "none",
              transition: "transform 180ms ease-out",
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        </>
      )}
    </div>
    </DefectActionsCtx.Provider>
  );
}

function SalesAttending({
  projectId, attendees, options, others, notOpenedByRep, canWrite, busy, setBusy, notify, confirm, reload,
}: {
  projectId: number;
  attendees: SalesAttendee[];
  options: SalesRepOption[];
  others: StaffOption[];
  notOpenedByRep: Map<number, number>;
  canWrite: boolean;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  confirm: ConfirmFn;
  reload: () => void;
}) {
  const [adding, setAdding] = useState(false);
  // Multi-select (owner 2026-07-23): tick several reps, add them in one go —
  // mirrors the desktop checkbox list instead of the old one-at-a-time picker.
  const [picks, setPicks] = useState<Set<number>>(new Set());
  const [staffPicks, setStaffPicks] = useState<Set<number>>(new Set());
  const present = new Set(attendees.map((a) => a.sales_rep_id));
  const available = options.filter((o) => !present.has(o.id));
  const pickedCount = picks.size + staffPicks.size;
  type PickItem =
    | { kind: "rep"; id: number; name: string; code: string | null }
    | { kind: "staff"; id: number; name: string };
  /* Owner 2026-10-24: the list is the Sales Team; other departments' staff
     behind "Show other staff", as on desktop. */
  const [showOthers, setShowOthers] = useState(false);
  const pickItems: PickItem[] = [
    ...available.map((o): PickItem => ({ kind: "rep", id: o.id, name: o.name ?? `#${o.id}`, code: o.code })),
    ...(showOthers ? others : []).map((s): PickItem => ({ kind: "staff", id: s.user_id, name: s.name || s.email })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  const toggle = (id: number) =>
    setPicks((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleStaff = (userId: number) =>
    setStaffPicks((prev) => {
      const n = new Set(prev);
      if (n.has(userId)) n.delete(userId);
      else n.add(userId);
      return n;
    });

  const addSelected = async () => {
    if (!pickedCount) return;
    setBusy(true);
    try {
      for (const repId of picks) {
        await api.post(`/api/projects/${projectId}/sales-attendees`, { sales_rep_id: repId });
      }
      for (const userId of staffPicks) {
        await api.post(`/api/projects/${projectId}/sales-attendees`, { user_id: userId });
      }
      setPicks(new Set());
      setStaffPicks(new Set());
      setAdding(false);
      reload();
    } catch (e) {
      await notify({ title: "Failed to add", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: SalesAttendee) => {
    const label = a.rep_name || a.user_name || `Rep #${a.sales_rep_id}`;
    if (!(await confirm({ title: "Remove from attendance?", body: `${label} will no longer be listed as attending.`, confirmLabel: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      await api.del(`/api/projects/${projectId}/sales-attendees/${a.sales_rep_id}`);
      reload();
    } catch (e) {
      await notify({ title: "Failed to remove", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "10px 0 6px" }}>
        <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)" }}>Sales attending</span>
        {canWrite && !adding && (available.length > 0 || others.length > 0) && (
          <button className="tinybtn" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => setAdding(true)}>+ Add</button>
        )}
      </div>
      {adding && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ maxHeight: 240, overflowY: "auto", border: "1px solid var(--hz-c-border-subtle)", borderRadius: 10 }}>
            {pickItems.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)", padding: "9px 11px" }}>Everyone is already attending.</div>
            )}
            {pickItems.map((it, i) => (
              <label
                key={it.kind === "rep" ? `rep-${it.id}` : `staff-${it.id}`}
                style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 11px", borderTop: i === 0 ? "none" : "1px solid var(--hz-dk-border-subtle, #eceee9)", cursor: busy ? "default" : "pointer" }}
              >
                <input
                  type="checkbox"
                  checked={it.kind === "rep" ? picks.has(it.id) : staffPicks.has(it.id)}
                  disabled={busy}
                  onChange={() => (it.kind === "rep" ? toggle(it.id) : toggleStaff(it.id))}
                />
                {it.kind === "rep" && <span className="money" style={{ fontSize: 10, color: "var(--hz-c-ink-soft)" }}>{it.code || "—"}</span>}
                <span style={{ fontSize: 13, flex: 1, minWidth: 0 }}>{it.name}</span>
                {it.kind === "staff" && (
                  <span style={{ fontSize: 8.5, fontWeight: 700, textTransform: "uppercase", letterSpacing: ".05em", color: "var(--hz-dk-accent, #b4791a)", background: "var(--hz-dk-warning-bg, #fdf1dc)", borderRadius: 10, padding: "1px 6px" }} title="Not in the Sales Team yet — adding puts them in it">+ team</span>
                )}
              </label>
            ))}
            {others.length > 0 && (
              <button type="button" onClick={() => setShowOthers(!showOthers)}
                style={{ display: "block", width: "100%", textAlign: "left", padding: "9px 11px", borderTop: "1px solid var(--hz-dk-border-subtle, #eceee9)", background: "none", border: 0, color: "var(--hz-c-primary)", fontSize: 12 }}>
                {showOthers ? "Hide staff outside the Sales Team" : `Show other staff (${others.length}) - not in the Sales Team`}
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 7, marginTop: 7 }}>
            <button
              className="tinybtn"
              style={{ background: "var(--hz-c-primary)", borderColor: "var(--hz-dk-primary, #16695f)", color: "#fff" }}
              disabled={busy || pickedCount === 0}
              onClick={addSelected}
            >
              Add selected{pickedCount ? ` (${pickedCount})` : ""}
            </button>
            <button className="tinybtn" disabled={busy} onClick={() => { setAdding(false); setPicks(new Set()); setStaffPicks(new Set()); }}>Cancel</button>
          </div>
        </div>
      )}
      {attendees.length === 0 && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)" }}>None assigned.</div>}
      {attendees.length > 0 && (
        <div style={{ border: "1px solid var(--hz-c-border-subtle)", borderRadius: 10, overflow: "hidden" }}>
          {attendees.map((s, i) => (
            <div key={s.sales_rep_id} style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 11px", borderTop: i === 0 ? "none" : "1px solid var(--hz-dk-border-subtle, #eceee9)" }}>
              <span className="money" style={{ fontSize: 10, color: "var(--hz-c-ink-soft)" }}>{s.rep_code || "—"}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--hz-c-ink)", flex: 1, minWidth: 0 }}>{s.rep_name || s.user_name || "—"}</span>
              {(notOpenedByRep.get(s.sales_rep_id) ?? 0) > 0 && (
                <span className="money" style={{ fontSize: 11, fontWeight: 700, color: "var(--hz-dk-err, #b42318)" }}>{fmtRmSen(notOpenedByRep.get(s.sales_rep_id))}</span>
              )}
              {canWrite && (
                <button aria-label="Remove" className="tinybtn" disabled={busy} style={{ padding: "3px 7px", color: "var(--hz-dk-err, #a13a34)", fontWeight: 700 }} onClick={() => remove(s)}>×</button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function SalesPanel({
  projectId, incomeLines, listHidden, finalTotalRm, bills, canLogSale, busy, setBusy, prompt, notify, reload,
}: {
  projectId: number;
  incomeLines?: FinanceLine[];
  listHidden: boolean;
  finalTotalRm: number | null;
  bills: MobileProjectSalesBillsQuery;
  canLogSale: boolean;
  busy: boolean;
  setBusy: SetBusy;
  prompt: PromptFn;
  notify: NotifyFn;
  reload: () => void;
}) {
  const posQ = useMobileProjectPosSales(projectId, true);
  const logSale = async () => {
    const amtStr = await prompt({
      title: "Sale amount (RM)",
      placeholder: "0.00",
      validate: validateSaleAmount,
    });
    if (amtStr == null) return;
    const ref = await prompt({ title: "Reference no. (optional)", placeholder: "e.g. INV-123" });
    if (ref == null) return;
    const today = todayInAppTz();
    setBusy(true);
    try {
      const amount = saleAmountRm(amtStr);
      await api.post(`/api/sales/entries`, {
        project_id: projectId,
        quick_log: true,
        amount,
        ref_no: ref.trim() || null,
        occurred_at: today,
      });
      reload();
      if (listHidden) await notify({ title: "Sale saved", body: `${formatCurrency(amount)} is recorded. You don't have access to see the list.` });
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const income = (incomeLines ?? []).filter((l) => (l.kind ?? "").toLowerCase() === "income");

  return (
    <details className="pacc" open>
      <summary>
        <span className="psec-t">Sales</span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
      </summary>
      <div className="pbody">
        <MobilePmsPosSales query={posQ} />
        {!posQ.data?.pos_enabled && <MobilePmsSalesBills query={bills} />}
        {!posQ.data?.pos_enabled && <MobilePmsSalesOrders projectId={projectId} finalTotalRm={finalTotalRm} />}
        <div style={{ display: "flex", alignItems: "center", margin: "0 0 6px" }}>
          <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)" }}>Sales entries</span>
          {canLogSale && <button className="tinybtn" style={{ marginLeft: "auto", color: "var(--hz-c-primary)", borderColor: "var(--hz-dk-primary-line, #bcdcd7)" }} disabled={busy} onClick={logSale}>+ Log sale</button>}
        </div>
        {income.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)" }}>{listHidden ? "You don't have access to see the recorded sales." : "No sales recorded."}</div>
        ) : (
          <div style={{ border: "1px solid var(--hz-dk-border-subtle, #eceee9)", borderRadius: 10, overflow: "hidden" }}>
            {income.map((line, i) => (
              <div key={`${line.source ?? "l"}-${line.id}`} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", borderTop: i === 0 ? "none" : "1px solid var(--hz-dk-border-subtle, #eceee9)", flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 90, fontSize: 12, color: "var(--hz-c-ink-secondary)" }}>{line.description || ledgerCategoryLabel(line.category || "sales")}</span>
                <span className="money" style={{ fontSize: 12, fontWeight: 700, color: "var(--hz-c-synced)" }}>{formatCurrency(line.amount)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

function StagePipeline({ startDate, checklist, setupCrew, setupStartAt }: {
  startDate: string | null;
  checklist?: ChecklistItem[];
  setupCrew?: string | null;
  setupStartAt?: string | null;
}) {
  const today = todayInAppTz();
  const { currentIdx, allDone, lastIdx } = projectStage(
    checklist ?? [], setupArrangedOf(setupCrew ?? null, setupStartAt ?? null), driverKeyedOf(setupCrew ?? null), startDate, today,
  );
  const todayMs = new Date(`${today}T00:00:00`).getTime();
  const startMs = startDate ? new Date(`${startDate}T00:00:00`).getTime() : null;
  const deadlineMs = (offset: number) => (startMs != null ? startMs + offset * 86400000 : null);

  type State = "done" | "current" | "overdue" | "todo";
  const dotStyle = (state: State): React.CSSProperties =>
    state === "done"
      ? { background: "#2f8a5b", color: "#fff" }
      : state === "overdue"
        ? { background: "#b23a3a", color: "#fff" }
        : state === "current"
          ? { background: "#cf9a2e", color: "#fff" }
          : { background: "var(--hz-c-surface)", border: "2px solid var(--hz-c-border)", color: "var(--hz-c-ink-soft)" };

  return (
    <div className="card"><div className="card-b">
      <div className="fld-l" style={{ marginBottom: 8 }}>Pipeline</div>
      <div style={{ display: "flex", alignItems: "center", gap: 14, margin: "0 2px 8px" }}>
        {([["var(--hz-dk-synced, #2f8a5b)", "Done"], ["var(--hz-dk-accent, #cf9a2e)", "Pending"], ["var(--hz-dk-err, #b23a3a)", "Overdue"]] as const).map(([c, t]) => (
          <div key={t} style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <span style={{ width: 9, height: 9, borderRadius: "50%", background: c }} />
            <span style={{ fontSize: 10, color: "var(--hz-c-ink-secondary)" }}>{t}</span>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 2, overflowX: "auto", padding: "4px 2px 6px" }}>
        {PROJECT_STAGES.map((st, i) => {
          const dl = deadlineMs(st.offset);
          const isDone = allDone ? true : i < currentIdx;
          const isCurrent = !allDone && i === currentIdx;
          const lateDays = isCurrent && i !== lastIdx && dl != null && todayMs > dl ? Math.round((todayMs - dl) / 86400000) : 0;
          const overdue = lateDays > 0;
          const state: State = isDone ? "done" : overdue ? "overdue" : isCurrent ? "current" : "todo";
          const offLabel = st.offset >= 0 ? `T+${st.offset}d` : `T${st.offset}d`;
          return (
            <div key={st.label} className="pstage">
              <span className="pdot" style={dotStyle(state)}>{i + 1}</span>
              <span style={{ fontSize: 9, fontWeight: state === "todo" ? 400 : 700, color: state === "todo" ? "var(--hz-c-ink-muted)" : "var(--hz-c-ink)", lineHeight: 1.1 }}>{st.label}</span>
              <span style={{ fontSize: 8, color: "var(--hz-c-ink-soft)" }}>{offLabel}</span>
              {overdue && <span style={{ fontSize: 8, fontWeight: 700, color: "var(--hz-dk-err, #b23a3a)" }}>{lateDays}d late</span>}
            </div>
          );
        })}
      </div>
    </div></div>
  );
}


const NEXT_STATUS: Record<string, "pending" | "done" | "na"> = {
  pending: "done",
  done: "na",
  na: "pending",
  blocked: "done",
};

function TasklistSectionView({
  projectId, sections, items, progress, attachments, projectStart, projectEnd, canTick, can, busy, setBusy, notify, prompt, reload, lastEventExpoMap,
}: {
  projectId: number;
  lastEventExpoMap: LastEventExpoMap | null;
  sections?: TasklistSection[];
  items?: ChecklistItem[];
  progress?: SectionProgress[];
  attachments?: TaskAttachment[];
  projectStart: string | null;
  projectEnd: string | null;
  canTick: boolean;
  can: (perm: string) => boolean;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  prompt: PromptFn;
  reload: () => void;
}) {
  const list = items ?? [];
  const secs = sections ?? [];

  const attachBySection = useMemo(() => {
    const m = new Map<number, TaskAttachment[]>();
    for (const a of attachments ?? []) {
      if (a.archived_at) continue;
      const arr = m.get(a.item_id) ?? [];
      arr.push(a);
      m.set(a.item_id, arr);
    }
    return m;
  }, [attachments]);
  const bySection = useMemo(() => {
    const m = new Map<number, ChecklistItem[]>();
    for (const it of list) {
      const key = it.section_id ?? 0;
      const arr = m.get(key) ?? [];
      arr.push(it);
      m.set(key, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.seq - b.seq);
    return m;
  }, [list]);

  const orderedSecs = [...secs].sort((a, b) => a.sort_order - b.sort_order);
  const progressById = new Map((progress ?? []).map((p) => [p.id, p]));

  const [view, setView] = useState<"list" | "gantt">("list");
  const [flashId, setFlashId] = useState<number | null>(null);
  useEffect(() => {
    if (flashId == null || view !== "list") return;
    const el = document.getElementById(`pms-task-${flashId}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    const t = setTimeout(() => setFlashId(null), 1600);
    return () => clearTimeout(t);
  }, [flashId, view]);
  const openTask = (taskId: number) => { setView("list"); setFlashId(taskId); };

  const renderRows = (rows: ChecklistItem[]) =>
    rows.map((it) => (
      <div
        key={it.id}
        id={`pms-task-${it.id}`}
        style={flashId === it.id ? { outline: "2px solid var(--hz-c-primary)", outlineOffset: 2, borderRadius: 8 } : undefined}
      >
        <TaskRow
          item={it}
          attachments={attachBySection.get(it.id) ?? []}
          canTick={canTick}
          can={can}
          busy={busy}
          setBusy={setBusy}
          notify={notify}
          prompt={prompt}
          reload={reload}
        />
      </div>
    ));

  const totalTasks = list.length;

  return (
    <details className="pacc" open>
      <summary>
        <span className="psec-t">{`Tasklist${totalTasks ? ` (${totalTasks})` : ""}`}</span>
        <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--hz-c-ink-soft)" }}>{view === "gantt" ? "Timeline" : "List · Section"}</span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
      </summary>
      <div className="pbody">
        <div className="seg" style={{ marginBottom: 12 }}>
          <button className={view === "list" ? "on" : ""} onClick={() => setView("list")}>List</button>
          <button className={view === "gantt" ? "on" : ""} onClick={() => setView("gantt")}>Gantt</button>
        </div>
        {view === "gantt" ? (
          <MobileGantt
            projectStart={projectStart}
            projectEnd={projectEnd}
            sections={orderedSecs}
            sectionProgress={progress ?? []}
            tasks={list}
            onTaskClick={openTask}
          />
        ) : (
          <>
            {totalTasks === 0 && !orderedSecs.length && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)" }}>No tasks yet.</div>}
            {orderedSecs.map((sec) => {
              const rows = bySection.get(sec.id) ?? [];
              // Owner 2026-07-17: a section with NO visible tasks for this
              // viewer renders nothing at all — previously the bare title +
              // "No tasks in this section" still showed (e.g. PAYMENT / BOOTH
              // LAYOUT headers on the sales simplified view).
              if (rows.length === 0) return null;
              const prog = progressById.get(sec.id);
              return (
                <div key={sec.id} style={{ marginTop: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0 2px" }}>
                    {/* Owner 2026-07-15: drop the trailing "DOCUMENTS" word — display only, section name in data stays intact (backend gating matches it). */}
                    <span style={{ fontSize: 11, fontWeight: 800, color: "var(--hz-c-ink)" }}>{(sec.name || "").replace(/\s+documents$/i, "")}</span>
                    {prog && <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 700, color: "var(--hz-c-ink-soft)" }}>{prog.done}/{prog.total}</span>}
                  </div>
                  {/^expo map/i.test((sec.name || "").trim()) && lastEventExpoMap && <LastEventExpoMapBlock data={lastEventExpoMap} />}
                  {renderRows(rows)}
                </div>
              );
            })}
            {(() => {
              const rows = bySection.get(0) ?? [];
              if (!rows.length) return null;
              return (
                <div style={{ marginTop: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0 2px" }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: "var(--hz-c-ink)" }}>Uncategorised</span>
                  </div>
                  {renderRows(rows)}
                </div>
              );
            })()}
          </>
        )}
      </div>
    </details>
  );
}

// Per-photo remark (owner 2026-07-16): each attachment carries its own caption,
// edited inline under its file chip and saved via PATCH /checklist/attachments/:id.
// Owns its state so a parent re-render doesn't clobber an in-progress edit.
const REMARK_UNSAVED = { fontSize: 11, color: "var(--hz-dk-festive-b, #B8331F)", paddingLeft: 2, paddingTop: 2 } as const;

export function AttachRemark({ att, canEdit }: { att: TaskAttachment; canEdit: boolean }) {
  const [cap, setCap] = useState(att.caption ?? "");
  const [saved, setSaved] = useState(att.caption ?? "");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async () => {
    const v = cap.trim();
    if (v === saved.trim()) return;
    setSaving(true); setFailed(false);
    try {
      await api.patch(`/api/projects/checklist/attachments/${att.id}`, { caption: v });
      setSaved(v);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  if (!canEdit) {
    return cap.trim() ? (
      <div style={{ fontSize: 11.5, color: "var(--hz-dk-ink-muted, #6b6f63)", paddingLeft: 2, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
        <b style={{ color: "var(--hz-dk-ink-soft, #8c968a)" }}>Remark:</b> {cap}
      </div>
    ) : null;
  }
  return (
    <>
      <textarea
        className="fld-i"
        value={cap}
        disabled={saving}
        rows={2}
        onChange={(e) => { setCap(e.target.value); setFailed(false); }}
        onBlur={() => void save()}
        placeholder="Add remark…"
        style={{ fontSize: 12, padding: "5px 8px", resize: "vertical", whiteSpace: "pre-wrap", wordBreak: "break-word" }}
      />
      {failed && <div style={REMARK_UNSAVED}>Not saved. Tap out of the box to try again.</div>}
    </>
  );
}

// Item-level remark box (owner 2026-07-16, relocated same evening): the sales
// PIC's photo tasks — Setup Image, Defect List — carry a
// standalone remark fillable WITHOUT uploading a file. Saved to the item's
// `notes` via PATCH /checklist/:id. (Was on Weekend Activity/Deco earlier that
// day; owner moved it here.)
export function ItemRemark({ it, canEdit }: { it: ChecklistItem; canEdit: boolean }) {
  const [val, setVal] = useState(it.notes ?? "");
  const [saved, setSaved] = useState(it.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async () => {
    const v = val.trim();
    if (v === saved.trim()) return;
    setSaving(true); setFailed(false);
    try {
      await api.patch(`/api/projects/checklist/${it.id}`, { notes: v });
      setSaved(v);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  if (!canEdit) {
    return (it.notes ?? "").trim() ? (
      <div style={{ padding: "0 0 8px 24px", fontSize: 11.5, color: "var(--hz-dk-ink-muted, #6b6f63)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
        <b style={{ color: "var(--hz-dk-ink-soft, #8c968a)" }}>Remark:</b> {it.notes}
      </div>
    ) : null;
  }
  return (
    <div style={{ padding: "0 0 8px 24px" }}>
      <textarea
        className="fld-i"
        value={val}
        disabled={saving}
        rows={2}
        onChange={(e) => { setVal(e.target.value); setFailed(false); }}
        onBlur={() => void save()}
        placeholder="Add remark…"
        style={{ fontSize: 12, padding: "6px 9px", resize: "vertical", whiteSpace: "pre-wrap", wordBreak: "break-word" }}
      />
      {failed && <div style={REMARK_UNSAVED}>Not saved. Tap out of the box to try again.</div>}
    </div>
  );
}

function TaskRow({
  item: it, attachments, canTick, can, busy, setBusy, notify, prompt, reload,
}: {
  item: ChecklistItem;
  attachments: TaskAttachment[];
  canTick: boolean;
  can: (perm: string) => boolean;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  prompt: PromptFn;
  reload: () => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { user } = useAuth();
  const confirm = useConfirm();
  const [viewIdx, setViewIdx] = useState<number | null>(null);
  const files = attachments.filter((a) => !a.archived_at);
  const status = (it.status ?? "").toLowerCase();
  const done = status === "done";
  const na = status === "na";
  const c = it.role_label ? roleColor(it.role_label) : null;
  // A row the caller can't tick because it needs a specific permission.
  // Approval keys are EXPLICIT-only (owner matrix 2026-07-21) — `*` holders
  // are not automatically approvers; see auth/projectAccess.ts.
  const permBlocked =
    !!it.required_perm && !holdsChecklistApproval(user?.permissions, it.required_perm);
  // Attach button: full-write users get it on every task; tick-only users
  // (drivers) only on tasks badged for THEIR role — a driver should upload
  // to "Setup Image · DRIVER", not to BD/PURCHASER/SALES PIC tasks
  // (owner 2026-07-09). Helpers/storekeepers work the same field tasks as
  // drivers, so they attach on DRIVER-badged rows too (owner 2026-07-13) —
  // no task is ever badged HELPER/STOREKEEPER.
  const tickOnly = canTick && !can("projects.write");
  const roleMatchesUser = roleLabelAdmitsRole(it.role_label, user?.role_name);
  // Gated row, no approval key, but the row is badged for THIS user's function
  // (the purchaser on her own Exchange List / Stock In / Stock Out): since
  // 2026-08-17 the backend lets the owner function toggle N/A — only
  // 'done' stays key-only. Their tap cycle therefore SKIPS 'done':
  // pending <-> na. Key holders keep the full pending -> done -> na cycle.
  const naOnly = permBlocked && canTick && roleMatchesUser;
  const canRowTick = canTick && (!permBlocked || naOnly);
  const canAttach = canTick && (!tickOnly || roleMatchesUser);
  // Owner 2026-09-03: "every user can delete/remove file or image from their own
  // task, both pc and mobile pms" — REPLACES the 2026-08-05 managers-only rule
  // (`canAttach && can("projects.manage")`), which had left crew and sales able
  // to upload a wrong photo they could not then take off. Delete now follows
  // ATTACH on both surfaces: canAttach is already scoped to the row the caller
  // may work on (tick-only roles to their own badge) and folds in the row-edit
  // gate, so a row the caller may not work on still refuses. An archived project
  // no longer locks it (docs/bugs/0893), exactly as on the desktop.
  const canRemoveFile = canAttach;

  const cycle = async () => {
    if (!canRowTick || busy) return;
    const next = naOnly
      ? (status === "na" ? "pending" : "na")
      : (NEXT_STATUS[status] ?? "done");
    setBusy(true);
    try {
      await api.post(`/api/projects/checklist/${it.id}/status`, { status: next });
      reload();
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const setPill = async (v: string) => {
    if (v === (it.pill_value || "unpaid") || busy) return;
    setBusy(true);
    try {
      await api.patch(`/api/projects/checklist/${it.id}`, { pill_value: v });
      reload();
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File, caption?: string) => {
    if (file.size > 10 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 10MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const capParam = caption && caption.trim() ? `&caption=${encodeURIComponent(caption.trim())}` : "";
      await api.putBinary(
        `/api/projects/checklist/${it.id}/attachments?ext=${encodeURIComponent(ext)}&name=${encodeURIComponent(file.name)}${capParam}`,
        buf,
        file.type || "application/octet-stream",
      );
      reload();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const review = async (action: "approve" | "reject") => {
    const body: Record<string, unknown> = { action };
    if (action === "reject") {
      const reason = await prompt({ title: `Reject "${it.title}"?`, placeholder: "Reason (required)", validate: (v) => (v.trim() ? null : "A reason is required.") });
      if (reason == null || !reason.trim()) return;
      body.reason = reason.trim();
    }
    setBusy(true);
    try {
      await api.post(`/api/projects/checklist/${it.id}/review`, body);
      reload();
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const removeAttachment = async (attId: number, name: string | null | undefined) => {
    if (!(await confirm({ title: `Remove ${name || "this file"}?`, confirmLabel: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      await api.del(`/api/projects/checklist/attachments/${attId}`);
      reload();
    } catch (e) {
      await notify({ title: "Remove failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const fileChips = files.length > 0 && (
    <div style={{ display: "flex", flexDirection: "column", gap: 9, padding: "0 0 8px 24px" }}>
      {files.map((a, i) => (
        <div key={a.id} style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 340 }}>
          <span style={{ display: "inline-flex", alignItems: "stretch", maxWidth: 210 }}>
            <button
              type="button"
              className="tinybtn"
              style={{ display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0, maxWidth: 190, ...(canRemoveFile ? { borderTopRightRadius: 0, borderBottomRightRadius: 0, borderRight: "none" } : null) }}
              onClick={() => setViewIdx(i)}
              title={a.file_name ?? undefined}
            >
              {(a.mime_type || "").startsWith("image/") ? (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}><path d="M13.2 6.5 7 12.7a4.4 4.4 0 1 0 6.2 6.2l6.5-6.5a2.9 2.9 0 1 0-4.1-4.1l-6.5 6.5a1.5 1.5 0 1 0 2.1 2.1l6.1-6.2" /></svg>
              )}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.file_name || "File"}</span>
            </button>
            {canRemoveFile && (
              <button
                type="button"
                className="tinybtn"
                disabled={busy}
                style={{ flex: "none", padding: "0 7px", borderTopLeftRadius: 0, borderBottomLeftRadius: 0, color: "var(--hz-dk-err, #a13a34)", display: "inline-flex", alignItems: "center" }}
                onClick={() => void removeAttachment(a.id, a.file_name)}
                title="Remove file"
                aria-label="Remove file"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            )}
          </span>
          {/^defect (list|item)/i.test((it.title || "").trim()) && <AttachRemark att={a} canEdit={canAttach} />}
          {/^defect (list|item)/i.test((it.title || "").trim()) && <DefectFileActions att={a} />}
        </div>
      ))}
    </div>
  );
  const fileViewer = viewIdx != null && files[viewIdx] ? (
    <MediaLightbox
      items={files.map((a): MediaItem => ({
        r2_key: a.r2_key,
        content_type: a.mime_type ?? mimeFromKey(a.r2_key),
        caption: a.file_name,
      }))}
      index={viewIdx}
      onChange={setViewIdx}
      onClose={() => setViewIdx(null)}
      baseUrl="/api/projects/attachments"
      badge={it.title}
    />
  ) : null;

  // Defect List (owner 2026-07-16): a remark is COMPULSORY before each photo —
  // tapping Attach prompts for it, then opens the picker. HOOKS ALL SIT ABOVE THE
  // PILL-ROW RETURN: below it, a tick row called one hook more (React #310).
  const isDefectList = (it.title || "").trim().toLowerCase().startsWith("defect list");
  const pendingCaptionRef = useRef<string | undefined>(undefined);
  const startAttach = async () => {
    if (isDefectList) {
      const remark = await prompt({
        title: "Remark for this photo",
        placeholder: "Describe the defect (required)",
        validate: (v) => (v.trim() ? null : "Please write a remark before uploading."),
      });
      if (remark == null || !remark.trim()) return;
      pendingCaptionRef.current = remark.trim();
    }
    fileRef.current?.click();
  };
  if (it.pill_kind) {
    const opts = paymentPillOptions(it.pill_kind);
    const cur = it.pill_value || "unpaid";
    return (
      <>
      <div className="docrow" style={{ flexWrap: "wrap", alignItems: "flex-start" }}>
        <span style={{ width: 15, height: 15, flex: "none" }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--hz-c-ink)" }}>{it.title}</div>
          {it.role_label && c && roleLabelParts(it.role_label).map((part) => (
            <span key={part} className="rbadge" style={{ background: `color-mix(in srgb, ${roleColor(part)} 12%, transparent)`, color: roleColor(part), marginTop: 4, marginRight: 4, display: "inline-flex" }}>{formatRoleLabel(part)}</span>
          ))}
        </div>
        {opts.map(([v, label]) => {
          const on = v === cur;
          return (
            <button
              key={v}
              className="tinybtn"
              disabled={!canTick || busy || on}
              style={{ background: on ? (v === "none" ? "var(--hz-c-surface-2)" : v === "unpaid" ? "var(--hz-c-warning-bg)" : "var(--hz-c-synced-bg)") : "var(--hz-c-surface)", color: v === "none" ? "var(--hz-c-ink-muted)" : v === "unpaid" ? "var(--hz-c-warning-text)" : "var(--hz-c-synced)", fontWeight: on ? 800 : 700 }}
              onClick={() => setPill(v)}
            >
              {label}
            </button>
          );
        })}
        {canAttach && (
          <>
            <input ref={fileRef} type="file" multiple style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files || []); for (const f of files) await upload(f); if (fileRef.current) fileRef.current.value = ""; }} />
            <button className="tinybtn" style={{ minWidth: 60, display: "inline-flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, lineHeight: 1, boxSizing: "border-box", border: "none", background: "transparent", color: "var(--hz-c-ink-muted)", padding: "4px 6px" }} disabled={busy} onClick={() => fileRef.current?.click()} title={attachments.length ? `${attachments.length} file(s)` : "Attach"}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}><path d="M13.2 6.5 7 12.7a4.4 4.4 0 1 0 6.2 6.2l6.5-6.5a2.9 2.9 0 1 0-4.1-4.1l-6.5 6.5a1.5 1.5 0 1 0 2.1 2.1l6.1-6.2" /></svg>
              <span style={{ fontSize: 9, fontWeight: 700 }}>{attachments.length ? `Attach (${attachments.length})` : "Attach"}</span>
            </button>
          </>
        )}
      </div>
      {fileChips}
      {fileViewer}
      </>
    );
  }

  const reviewStatus = (it.review_status ?? "").toLowerCase();
  const awaitingReview = reviewStatus === "pending_review" || reviewStatus === "amended";
  return (
    <div style={{ borderTop: "1px solid var(--hz-dk-border-subtle, #eceee9)" }}>
    <div className="docrow" style={{ flexWrap: "wrap", borderTop: "none", alignItems: "flex-start" }}>
      <span
        role={canRowTick ? "button" : undefined}
        onClick={cycle}
        title={naOnly ? "Toggle N/A" : permBlocked ? `Requires ${it.required_perm}` : canRowTick ? "Cycle status" : undefined}
        style={{ flex: "none", display: "flex", cursor: canRowTick ? "pointer" : "default", opacity: busy ? 0.6 : 1 }}
      >
        {done ? (
          <span style={{ width: 15, height: 15, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", background: "#2f8a5b" }}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
        ) : na ? (
          <span style={{ width: 15, height: 15, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", border: "2px solid var(--hz-c-border)", fontSize: 8, fontWeight: 800, color: "var(--hz-c-ink-soft)" }}>N</span>
        ) : (
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--hz-dk-ink-soft, #9aa093)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /></svg>
        )}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: na ? "var(--hz-c-ink-soft)" : "var(--hz-c-ink)", textDecoration: na ? "line-through" : "none" }}>{it.title}</div>
        {it.role_label && c && roleLabelParts(it.role_label).map((part) => (
          <span key={part} className="rbadge" style={{ background: `color-mix(in srgb, ${roleColor(part)} 12%, transparent)`, color: roleColor(part), marginTop: 4, marginRight: 4, display: "inline-flex" }}>{formatRoleLabel(part)}</span>
        ))}
      </div>
      {it.due_date && <span style={{ fontSize: 9.5, color: "var(--hz-c-ink-soft)", whiteSpace: "nowrap" }}>{dm(it.due_date)}</span>}
      {canAttach && (
        <>
          <input ref={fileRef} type="file" multiple style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files ?? []); const cap = pendingCaptionRef.current; pendingCaptionRef.current = undefined; for (const f of files) await upload(f, cap); if (fileRef.current) fileRef.current.value = ""; }} />
          <button className="tinybtn" style={{ minWidth: 60, display: "inline-flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, lineHeight: 1, boxSizing: "border-box", border: "none", background: "transparent", color: "var(--hz-c-ink-muted)", padding: "4px 6px" }} disabled={busy} onClick={() => void startAttach()} title={isDefectList ? "Write a remark, then upload" : attachments.length ? `${attachments.length} file(s)` : "Attach"}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none" }}><path d="M13.2 6.5 7 12.7a4.4 4.4 0 1 0 6.2 6.2l6.5-6.5a2.9 2.9 0 1 0-4.1-4.1l-6.5 6.5a1.5 1.5 0 1 0 2.1 2.1l6.1-6.2" /></svg>
            <span style={{ fontSize: 9, fontWeight: 700 }}>{attachments.length ? `Attach (${attachments.length})` : isDefectList ? "Add photo" : "Attach"}</span>
          </button>
        </>
      )}
      {/* Approve / Reject offered on an approval-gated task (required_perm) to
          a user HOLDING that permission until the task is approved/done (owner
          2026-07-21); non-gated tasks show them only while a submission awaits
          review. BUT only once a file is uploaded (owner 2026-07-29): there is
          nothing to approve before the document exists. */}
      {canTick && !done && files.length > 0 &&
        (it.required_perm ? holdsChecklistApproval(user?.permissions, it.required_perm) : awaitingReview) && (
        <>
          {/* Toggle (owner 2026-08-10): show only the reversing action — Approve
              hidden once approved, Reject hidden once rejected. */}
          {reviewStatus !== "approved" && (
            <button className="tinybtn" style={{ background: "var(--hz-c-synced-bg)", borderColor: "var(--hz-dk-primary-line, #bcdcd7)", color: "var(--hz-c-synced)" }} disabled={busy} onClick={() => review("approve")}>Approve</button>
          )}
          {reviewStatus !== "rejected" && (
            <button className="tinybtn" style={{ background: "var(--hz-dk-err-bg, #f7e7e5)", borderColor: "var(--hz-dk-err-line, #e6c9c6)", color: "var(--hz-dk-err, #a13a34)" }} disabled={busy} onClick={() => review("reject")}>Reject</button>
          )}
        </>
      )}
    </div>
    {fileChips}
    {(it.role_label ?? "").trim().toUpperCase().startsWith("SALES PIC") &&
      /^(setup image|defect list|event complete image)/i.test((it.title || "").trim()) &&
      <ItemRemark it={it} canEdit={canTick} />}
    {reviewStatus && reviewStatus !== "approved" && (
      <div style={{ padding: "0 0 6px 24px" }}>
        <span className="rbadge" style={{ background: reviewStatus === "rejected" ? "var(--hz-dk-err-bg, #f7e7e5)" : "var(--hz-c-warning-bg)", color: reviewStatus === "rejected" ? "var(--hz-dk-err, #a13a34)" : "var(--hz-c-warning-text)" }}>{humanize(reviewStatus).toUpperCase()}</span>
      </div>
    )}
    {fileViewer}
    </div>
  );
}

type CrewPerson = { name: string; phone?: string | null };
// `at` (owner 2026-10-26): each lorry's own setup / dismantle date+time. The
// desktop editor dropped the single shared window date; mobile shows per-lorry
// dates read-only (adding lorries / dates stays on desktop).
type LorryCrew = { plate: string; at?: string | null; drivers: CrewPerson[]; helpers: CrewPerson[] };
type PhaseCrew = { lorryCrew: LorryCrew[]; outsourced: CrewPerson[]; drivers: CrewPerson[]; helpers: CrewPerson[]; lorries: string[] };
const parseCrewJson = (raw: string | null | undefined): PhaseCrew => {
  const out: PhaseCrew = { lorryCrew: [], outsourced: [], drivers: [], helpers: [], lorries: [] };
  if (!raw || raw === "{}") return out;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const people = (v: unknown): CrewPerson[] =>
      (Array.isArray(v) ? v : [])
        .filter((p): p is { name?: unknown; phone?: unknown } => !!p && typeof p === "object")
        .filter((p) => typeof p.name === "string" && p.name.trim() !== "")
        .map((p) => ({ name: String(p.name), phone: typeof p.phone === "string" && p.phone ? p.phone : null }));
    if (Array.isArray(j.lorry_crew) && j.lorry_crew.length) {
      out.lorryCrew = (j.lorry_crew as any[]).map((l) => ({
        plate: typeof l?.plate === "string" ? l.plate : "",
        at: typeof l?.at === "string" ? l.at : null,
        drivers: people(l?.drivers),
        helpers: people(l?.helpers),
      }));
    }
    out.drivers = people(j.drivers);
    out.helpers = people(j.helpers);
    out.lorries = (Array.isArray(j.lorries) ? j.lorries : []).filter((l): l is string => typeof l === "string" && l.trim() !== "");
    const oc = j.outsourced as { enabled?: unknown; entries?: unknown } | undefined;
    if (oc?.enabled && Array.isArray(oc.entries)) {
      for (const e of oc.entries as Array<{ name?: unknown; phone?: unknown; plate?: unknown }>) {
        if (typeof e?.name === "string" && e.name.trim()) {
          const plate = typeof e.plate === "string" && e.plate.trim() ? ` · ${e.plate}` : "";
          out.outsourced.push({ name: `${e.name}${plate}`, phone: typeof e.phone === "string" && e.phone ? e.phone : null });
        }
      }
    }
    if (out.lorryCrew.length === 0 && (out.drivers.length || out.helpers.length || out.lorries.length)) {
      out.lorryCrew = out.lorries.length
        ? out.lorries.map((plate, i) => (i === 0 ? { plate, drivers: out.drivers, helpers: out.helpers } : { plate, drivers: [], helpers: [] }))
        : [{ plate: "", drivers: out.drivers, helpers: out.helpers }];
    }
  } catch {
  }
  return out;
};
const crewLabel = (p: CrewPerson): string => (p.phone ? `${p.name} (${formatPhone(p.phone)})` : p.name);
const crewIsEmpty = (c: PhaseCrew): boolean =>
  c.lorryCrew.length === 0 && c.outsourced.length === 0 && c.drivers.length === 0 && c.helpers.length === 0 && c.lorries.length === 0;
function CrewLine({ role, person }: { role: string; person: CrewPerson }) {
  return (
    <div style={{ display: "flex", gap: 7, fontSize: 10.5, lineHeight: 1.45, marginBottom: 3 }}>
      <span style={{ flex: "none", width: 44, color: "var(--hz-c-ink-soft)", fontWeight: 600 }}>{role}</span>
      <span style={{ flex: 1, minWidth: 0, color: "var(--hz-c-ink-secondary)" }}>
        {person.name}
        {person.phone ? <span style={{ color: "var(--hz-dk-ink-soft, #8a8f82)" }}> · {formatPhone(person.phone)}</span> : null}
      </span>
    </div>
  );
}


const isoDatePart = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return m ? m[1] : "";
};
const isoTimePart = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1] : "";
};

function SetupDismantle({
  projectId, project, photos, drivers, lorries, canWrite, canPhoto, canScheduleView, canScheduleEdit, busy, setBusy, patchProject, notify, reloadPhotos, confirm,
}: {
  projectId: number;
  project: ProjectDetail["project"];
  photos: PhasePhoto[];
  drivers: FleetStaff[];
  lorries: Lorry[];
  canWrite: boolean;
  /** Owner 2026-07-21: crew (driver/helper/storekeeper) manage the phase
   *  photos (upload / replace / remove / view) without canWrite — the
   *  backend gates on being crewed on that phase. */
  canPhoto?: boolean;
  /** Owner 2026-07-23: the mall-handbook Schedule reference block (desktop's
   *  ScheduleRef, phase="schedule") now renders on mobile too. Owner
   *  2026-07-29: HIDDEN unless canScheduleView — logistic views/downloads,
   *  the BD/owner tier (canScheduleEdit) uploads/removes. */
  canScheduleView?: boolean;
  canScheduleEdit?: boolean;
  busy: boolean;
  setBusy: SetBusy;
  patchProject: (body: Record<string, unknown>) => Promise<boolean>;
  notify: NotifyFn;
  reloadPhotos: () => void;
  confirm: ConfirmFn;
  prompt: PromptFn;
}) {
  const setupPhoto = photos.find((ph) => ph.phase === "setup");
  const dismantlePhoto = photos.find((ph) => ph.phase === "dismantle");
  const scheduleShots = photos.filter((ph): ph is PhasePhoto & { r2_key: string } => ph.phase === "schedule" && !!ph.r2_key);
  const schedRef = useRef<HTMLInputElement | null>(null);
  const [schedView, setSchedView] = useState<{ items: MediaItem[]; idx: number } | null>(null);
  // Owner 2026-08-03: NO remark step before upload — tapping Upload opens the
  // file picker straight away (the earlier prompt, even optional, was an unwanted
  // extra tap). Setup/dismantle times go in the standalone Remark box below.
  const startScheduleUpload = () => schedRef.current?.click();
  const uploadSchedule = async (file: File, caption?: string) => {
    if (file.size > 50 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 50MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const up = await api.putBinary<{ key: string; mime_type: string }>(
        `/api/projects/${projectId}/phase-photos/upload?phase=schedule&ext=${encodeURIComponent(ext)}`,
        buf,
        file.type || "application/octet-stream",
      );
      await api.post(`/api/projects/${projectId}/phase-photos`, { phase: "schedule", r2_key: up.key, content_type: up.mime_type, caption: caption ?? null });
      reloadPhotos();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (schedRef.current) schedRef.current.value = "";
    }
  };
  const removeSchedule = async (ph: PhasePhoto) => {
    if (!(await confirm({ title: "Remove this schedule screenshot?", confirmLabel: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      await api.del(`/api/projects/phase-photos/${ph.id}`);
      reloadPhotos();
    } catch (e) {
      await notify({ title: "Remove failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally { setBusy(false); }
  };

  // Service / Exchange photos (owner 2026-07-29): the mid-fair service/exchange
  // photos are now captured on MOBILE only — the desktop keeps a read-only
  // gallery. phase="service", same endpoints + owner/BD/logistic gate as the
  // schedule block. No required remark (matches the old desktop upload).
  const serviceShots = photos.filter((ph): ph is PhasePhoto & { r2_key: string } => ph.phase === "service" && !!ph.r2_key);
  const serviceRef = useRef<HTMLInputElement | null>(null);
  const [serviceView, setServiceView] = useState<{ items: MediaItem[]; idx: number } | null>(null);
  const uploadService = async (file: File) => {
    if (file.size > 50 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 50MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const up = await api.putBinary<{ key: string; mime_type: string }>(
        `/api/projects/${projectId}/phase-photos/upload?phase=service&ext=${encodeURIComponent(ext)}`,
        buf,
        file.type || "application/octet-stream",
      );
      await api.post(`/api/projects/${projectId}/phase-photos`, { phase: "service", r2_key: up.key, content_type: up.mime_type });
      reloadPhotos();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (serviceRef.current) serviceRef.current.value = "";
    }
  };
  const removeService = async (ph: PhasePhoto) => {
    if (!(await confirm({ title: "Remove this service photo?", confirmLabel: "Remove", danger: true }))) return;
    setBusy(true);
    try {
      await api.del(`/api/projects/phase-photos/${ph.id}`);
      reloadPhotos();
    } catch (e) {
      await notify({ title: "Remove failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally { setBusy(false); }
  };

  const anyData =
    project.setup_start_at || project.dismantle_start_at ||
    project.setup_driver_name || project.dismantle_driver_name ||
    project.setup_lorry_plate || project.dismantle_lorry_plate || photos.length > 0 ||
    !crewIsEmpty(parseCrewJson(project.setup_crew)) || !crewIsEmpty(parseCrewJson(project.dismantle_crew));

  return (
    <details className="pacc">
      <summary>
        <span className="psec-t">Setup &amp; dismantle</span>
        <span className="rbadge" style={{ marginLeft: "auto", background: "var(--hz-c-synced-bg)", color: "var(--hz-c-synced)" }}>LOGISTIC</span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
      </summary>
      <div className="pbody">
        {!anyData && !canWrite && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)", marginBottom: 12 }}>No setup or dismantle logistics assigned yet.</div>}

        {/* Schedule reference (owner 2026-07-23, mobile port of the desktop
            block): the mall handbook's official schedule screenshot. Owner
            2026-07-29: hidden from everyone except logistic (view/download)
            and the BD/owner edit tier. */}
        {canScheduleView && (
        <div style={{ border: "1px dashed var(--hz-c-border)", borderRadius: 10, padding: "9px 11px", marginBottom: 14 }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-muted)", marginBottom: 6 }}>Schedule reference</div>
          {scheduleShots.length === 0 && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)", marginBottom: canScheduleEdit ? 8 : 0 }}>No schedule screenshot uploaded yet.</div>}
          {scheduleShots.length > 0 && (
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: canScheduleEdit ? 8 : 0 }}>
              {scheduleShots.map((ph, i) => (
                <div key={ph.id} style={{ position: "relative" }}>
                  <div
                    role="button"
                    onClick={() => setSchedView({
                      items: scheduleShots.map((s): MediaItem => ({ r2_key: s.r2_key, content_type: mimeFromKey(s.r2_key), caption: s.caption ?? "Schedule reference" })),
                      idx: i,
                    })}
                    style={{ borderRadius: 8, overflow: "hidden", border: "1px solid var(--hz-c-border-subtle)", cursor: "pointer" }}
                  >
                    <R2Thumb r2Key={ph.r2_key} style={{ width: 84, height: 64 }} />
                  </div>
                  {canScheduleEdit && (
                    <button
                      aria-label="Remove schedule screenshot"
                      disabled={busy}
                      onClick={() => void removeSchedule(ph)}
                      style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: "1px solid var(--hz-c-border)", background: "var(--hz-c-surface)", color: "var(--hz-dk-err, #a13a34)", fontSize: 12, lineHeight: 1, cursor: "pointer" }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {scheduleShots.some((s) => s.caption) && (
            <div style={{ marginBottom: canScheduleEdit ? 8 : 0, display: "flex", flexDirection: "column", gap: 2 }}>
              {scheduleShots.filter((s) => s.caption).map((s) => (
                <div key={s.id} style={{ fontSize: 11.5, color: "var(--hz-dk-ink-muted, #6b6f63)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                  <b style={{ color: "var(--hz-dk-ink-soft, #8c968a)" }}>Remark:</b> {s.caption}
                </div>
              ))}
            </div>
          )}
          {canScheduleEdit && (
            <>
              <button className="tinybtn" style={{ width: "100%", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }} disabled={busy} onClick={() => void startScheduleUpload()}>
                <UploadGlyph />
                {scheduleShots.length ? "+ Add / replace screenshot" : "Upload handbook schedule (image or PDF)"}
              </button>
              <input ref={schedRef} type="file" multiple accept="image/*,application/pdf,.heic" style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files ?? []); for (const f of files) await uploadSchedule(f); if (schedRef.current) schedRef.current.value = ""; }} />
            </>
          )}
          {schedView && (
            <MediaLightbox
              items={schedView.items}
              index={schedView.idx}
              onChange={(i) => setSchedView((v) => (v ? { ...v, idx: i } : v))}
              onClose={() => setSchedView(null)}
              baseUrl="/api/projects/attachments"
              badge="Schedule"
            />
          )}
        </div>
        )}

        {/* Service / Exchange photos (owner 2026-07-29): mobile-only capture of
            the mid-fair service/exchange trip; desktop keeps a read-only gallery. */}
        <div style={{ border: "1px dashed var(--hz-c-border)", borderRadius: 10, padding: "9px 11px", marginBottom: 14 }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-muted)", marginBottom: 6 }}>Service / Exchange photos</div>
          {serviceShots.length === 0 && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)", marginBottom: canScheduleEdit ? 8 : 0 }}>No service photo yet.</div>}
          {serviceShots.length > 0 && (
            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: canScheduleEdit ? 8 : 0 }}>
              {serviceShots.map((ph, i) => (
                <div key={ph.id} style={{ position: "relative" }}>
                  <div
                    role="button"
                    onClick={() => setServiceView({
                      items: serviceShots.map((s): MediaItem => ({ r2_key: s.r2_key, content_type: mimeFromKey(s.r2_key), caption: s.caption ?? "Service photo" })),
                      idx: i,
                    })}
                    style={{ borderRadius: 8, overflow: "hidden", border: "1px solid var(--hz-c-border-subtle)", cursor: "pointer" }}
                  >
                    <R2Thumb r2Key={ph.r2_key} style={{ width: 84, height: 64 }} />
                  </div>
                  {canScheduleEdit && (
                    <button
                      aria-label="Remove service photo"
                      disabled={busy}
                      onClick={() => void removeService(ph)}
                      style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: "1px solid var(--hz-c-border)", background: "var(--hz-c-surface)", color: "var(--hz-dk-err, #a13a34)", fontSize: 12, lineHeight: 1, cursor: "pointer" }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {canScheduleEdit && (
            <>
              <button className="tinybtn" style={{ width: "100%" }} disabled={busy} onClick={() => serviceRef.current?.click()}>
                Add service photo
              </button>
              <input ref={serviceRef} type="file" multiple accept="image/*,video/*,application/pdf,.heic" style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files ?? []); for (const f of files) await uploadService(f); if (serviceRef.current) serviceRef.current.value = ""; }} />
            </>
          )}
          {serviceView && (
            <MediaLightbox
              items={serviceView.items}
              index={serviceView.idx}
              onChange={(i) => setServiceView((v) => (v ? { ...v, idx: i } : v))}
              onClose={() => setServiceView(null)}
              baseUrl="/api/projects/attachments"
              badge="Service"
            />
          )}
        </div>

        <PhaseBlock
          kind="Setup"
          projectId={projectId}
          project={project}
          photo={setupPhoto}
          drivers={drivers}
          lorries={lorries}
          canWrite={canWrite}
          canPhoto={canPhoto}
          busy={busy}
          setBusy={setBusy}
          patchProject={patchProject}
          notify={notify}
          reloadPhotos={reloadPhotos}
          confirm={confirm}
        />
        <div style={{ height: 1, background: "var(--hz-c-surface-dim)", margin: "14px 0" }} />
        <PhaseBlock
          kind="Dismantle"
          projectId={projectId}
          project={project}
          photo={dismantlePhoto}
          drivers={drivers}
          lorries={lorries}
          canWrite={canWrite}
          canPhoto={canPhoto}
          busy={busy}
          setBusy={setBusy}
          patchProject={patchProject}
          notify={notify}
          reloadPhotos={reloadPhotos}
          confirm={confirm}
        />
      </div>
    </details>
  );
}

function staffLabel(o: FleetStaff): string {
  const name = o.name || `#${o.id}`;
  const ph = o.phone ?? o.company_phone ?? o.companyPhone ?? null;
  return ph ? `${name} (${ph})` : name;
}

function StaffSelect({
  label, value, currentName, options, disabled, onChange, withContact,
}: {
  label: string;
  value: number | null | undefined;
  currentName: string | null | undefined;
  options: FleetStaff[];
  disabled: boolean;
  onChange: (id: number | null) => void;
  withContact?: boolean;
}) {
  return (
    <label className="fld" style={{ marginBottom: 6 }}>
      <span className="fld-l">{label}</span>
      <select className="fld-i" value={value ?? ""} disabled={disabled} onChange={(e) => { const v = e.target.value; onChange(v ? parseInt(v, 10) : null); }}>
        <option value="">— unassigned —</option>
        {value != null && currentName && !options.some((o) => o.id === value) && (
          <option value={value}>{currentName}</option>
        )}
        {options.map((o) => <option key={o.id} value={o.id}>{withContact ? staffLabel(o) : (o.name || `#${o.id}`)}</option>)}
      </select>
    </label>
  );
}

function PhaseBlock({
  kind, projectId, project, photo, drivers, lorries, canWrite, canPhoto: canPhotoProp, busy, setBusy, patchProject, notify, reloadPhotos, confirm,
}: {
  kind: "Setup" | "Dismantle";
  projectId: number;
  project: ProjectDetail["project"];
  photo: PhasePhoto | undefined;
  drivers: FleetStaff[];
  lorries: Lorry[];
  canWrite: boolean;
  canPhoto?: boolean;
  busy: boolean;
  setBusy: SetBusy;
  patchProject: (body: Record<string, unknown>) => Promise<boolean>;
  notify: NotifyFn;
  reloadPhotos: () => void;
  confirm: ConfirmFn;
}) {
  // Photo controls open to crew as well as writers (owner 2026-07-21); the
  // schedule/crew fields stay canWrite-only.
  const canPhoto = canWrite || !!canPhotoProp;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const accent = kind === "Setup" ? "var(--hz-dk-primary, #16695f)" : "var(--hz-dk-accent, #a16a2e)";
  const phase = kind.toLowerCase() as "setup" | "dismantle";
  const isSetup = kind === "Setup";
  const startAt = isSetup ? project.setup_start_at : project.dismantle_start_at;
  const driverId = isSetup ? project.setup_driver_user_id : project.dismantle_driver_user_id;
  const driverName = isSetup ? project.setup_driver_name : project.dismantle_driver_name;
  const lorryId = isSetup ? project.setup_lorry_id : project.dismantle_lorry_id;
  const lorryPlate = isSetup ? project.setup_lorry_plate : project.dismantle_lorry_plate;
  const startCol = isSetup ? "setup_start_at" : "dismantle_start_at";
  const driverCol = isSetup ? "setup_driver_user_id" : "dismantle_driver_user_id";
  const lorryCol = isSetup ? "setup_lorry_id" : "dismantle_lorry_id";

  const [date, setDate] = useState(isoDatePart(startAt));
  const [time, setTime] = useState(isoTimePart(startAt));
  const photoKey = photo?.r2_key ?? null;
  const [photoOpen, setPhotoOpen] = useState(false);
  const crew = parseCrewJson(isSetup ? project.setup_crew : project.dismantle_crew);
  const driverDisplay = driverName || crew.drivers.map(crewLabel).join(", ") || "—";
  const lorryDisplay = lorryPlate || crew.lorries.join(", ") || "—";

  const saveStart = async (d: string, t: string) => {
    if (!d) return;
    await patchProject({ [startCol]: `${d}T${t || "00:00"}:00` });
  };

  const uploadPhoto = async (file: File) => {
    if (file.size > 50 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 50MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const up = await api.putBinary<{ key: string; mime_type: string }>(
        `/api/projects/${projectId}/phase-photos/upload?phase=${phase}&ext=${encodeURIComponent(ext)}`,
        buf,
        file.type || "application/octet-stream",
      );
      await api.post(`/api/projects/${projectId}/phase-photos`, {
        phase,
        r2_key: up.key,
        content_type: up.mime_type,
      });
      void reloadPhotos();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <>
      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: accent, margin: "0 0 10px" }}>
        {kind}
      </div>
      {canWrite ? (
        <>
          {/* Single phase date — owner 2026-10-26: only the fallback quick-entry
              path when NO per-lorry crew is set. Once lorries exist, each carries
              its own date (shown read-only under Planned crew; set on desktop). */}
          {crewIsEmpty(crew) && (
            <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
              <label className="fld" style={{ flex: 1.4 }}>
                <span className="fld-l">{kind} date</span>
                <DateField fullWidth className="fld-i" value={date} disabled={busy} onChange={(iso) => { setDate(iso); void saveStart(iso, time); }}/>
              </label>
              <label className="fld" style={{ flex: 1 }}>
                <span className="fld-l">Start time</span>
                <input className="fld-i" type="time" value={time} disabled={busy} onChange={(e) => { setTime(e.target.value); void saveStart(date, e.target.value); }} />
              </label>
            </div>
          )}
          {crewIsEmpty(crew) && (
            <>
              <StaffSelect label={`${kind} driver & contact`} value={driverId} currentName={driverName} options={drivers} disabled={busy} onChange={(v) => { void patchProject({ [driverCol]: v }); }} withContact />
              <label className="fld" style={{ marginBottom: 6 }}>
                <span className="fld-l">Lorry / vehicle</span>
                <select className="fld-i" value={lorryId ?? ""} disabled={busy} onChange={(e) => { const v = e.target.value; void patchProject({ [lorryCol]: v ? parseInt(v, 10) : null }); }}>
                  <option value="">— unassigned —</option>
                  {lorryId != null && lorryPlate && !lorries.some((l) => l.id === lorryId) && (
                    <option value={lorryId}>{lorryPlate}</option>
                  )}
                  {lorries.map((l) => <option key={l.id} value={l.id}>{l.plate || `#${l.id}`}{l.is_internal === false ? " (outsource)" : ""}</option>)}
                </select>
              </label>
            </>
          )}
          {!crewIsEmpty(crew) && (
            <div style={{ margin: "0 0 10px" }}>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", marginBottom: 7 }}>Planned crew</div>
              {crew.lorryCrew.map((l, i) => (
                <div key={i} style={{ marginBottom: 9, paddingLeft: 9, borderLeft: "2px solid var(--hz-dk-border, #cfd4c9)" }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "var(--hz-dk-ink, #2f3329)", marginBottom: 4 }}>{l.plate || `Lorry ${i + 1}`}</div>
                  {l.at ? <div style={{ fontSize: 10, color: "var(--hz-dk-ink-soft, #8a8f82)", marginBottom: 4 }}>{dOnly(l.at)} · {tOnly(l.at)}</div> : null}
                  {l.drivers.map((p, j) => <CrewLine key={`d${j}`} role="Driver" person={p} />)}
                  {l.helpers.map((p, j) => <CrewLine key={`h${j}`} role="Helper" person={p} />)}
                </div>
              ))}
              {crew.outsourced.length > 0 && (
                <div style={{ paddingLeft: 9 }}>
                  {crew.outsourced.map((p, j) => <CrewLine key={`o${j}`} role="Outsrc." person={p} />)}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="pgrid2" style={{ marginBottom: 6 }}>
          {crewIsEmpty(crew) && <div><div className="pkv-l">{kind} date</div><div className="pkv-v">{dOnly(startAt)}</div></div>}
          {crewIsEmpty(crew) && <div><div className="pkv-l">Start time</div><div className="pkv-v">{tOnly(startAt)}</div></div>}
          {crewIsEmpty(crew) && <div><div className="pkv-l">{kind} driver</div><div className="pkv-v">{driverDisplay}</div></div>}
          {crewIsEmpty(crew) && <div><div className="pkv-l">Lorry / vehicle</div><div className="pkv-v">{lorryDisplay}</div></div>}
          {/* Read-only crew: same structured "Planned crew" layout as the
              editable view (owner 2026-07-16) — per-lorry plate header with
              Driver / Helper rows, so the helper portal matches the owner's. */}
          {!crewIsEmpty(crew) && (
            <div style={{ gridColumn: "1 / -1", marginTop: 2 }}>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", marginBottom: 7 }}>Planned crew</div>
              {crew.lorryCrew.map((l, i) => (
                <div key={i} style={{ marginBottom: 9, paddingLeft: 9, borderLeft: "2px solid var(--hz-dk-border, #cfd4c9)" }}>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "var(--hz-dk-ink, #2f3329)", marginBottom: 4 }}>{l.plate || `Lorry ${i + 1}`}</div>
                  {l.at ? <div style={{ fontSize: 10, color: "var(--hz-dk-ink-soft, #8a8f82)", marginBottom: 4 }}>{dOnly(l.at)} · {tOnly(l.at)}</div> : null}
                  {l.drivers.map((p, j) => <CrewLine key={`d${j}`} role="Driver" person={p} />)}
                  {l.helpers.map((p, j) => <CrewLine key={`h${j}`} role="Helper" person={p} />)}
                </div>
              ))}
              {crew.outsourced.length > 0 && (
                <div style={{ paddingLeft: 9 }}>
                  {crew.outsourced.map((p, j) => <CrewLine key={`o${j}`} role="Outsrc." person={p} />)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {/* Owner 2026-07-23: the "Replace photo" text button is gone (remove the
          photo, then tap-to-upload again) and Remove is the same floating ×
          every other file row uses. */}
      <div style={{ position: "relative" }}>
        <button
          type="button"
          disabled={busy || (!photoKey && !canPhoto)}
          onClick={() => { if (photoKey) setPhotoOpen(true); else if (canPhoto) fileRef.current?.click(); }}
          style={{ width: "100%", border: "1px solid var(--hz-c-border)", borderRadius: 11, background: "var(--hz-c-surface)", display: "flex", alignItems: "center", gap: 10, marginTop: 0, overflow: "hidden", cursor: photoKey || canPhoto ? "pointer" : "default", fontFamily: "inherit", padding: 0, textAlign: "left" }}
        >
          {photoKey ? (
            <R2Thumb r2Key={photoKey} style={{ width: 64, height: 54, flex: "none" }} />
          ) : (
            <div className="ph" style={{ width: 64, height: 54, flex: "none", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--hz-dk-ink-soft, #9aa093)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M14.5 4h-5L7.5 6.5H4A2 2 0 0 0 2 8.5v9A2 2 0 0 0 4 19.5h16a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-3.5L14.5 4Z" /><circle cx="12" cy="13" r="3.2" /></svg>
            </div>
          )}
          <div style={{ padding: "7px 0", minWidth: 0 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--hz-c-ink)" }}>{kind} photo{photoKey ? " · tap to view" : canPhoto ? " · tap to upload" : ""}</div>
            <div style={{ fontSize: 9.5, color: "var(--hz-c-ink-soft)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{uploaderCredit(photo)}</div>
          </div>
        </button>
        {photoKey && canPhoto && (
          <button
            aria-label={`Remove ${kind.toLowerCase()} photo`}
            disabled={busy}
            onClick={async () => {
              if (!photo) return;
              if (!(await confirm({ title: `Remove the ${kind.toLowerCase()} photo?`, confirmLabel: "Remove", danger: true }))) return;
              setBusy(true);
              try {
                await api.del(`/api/projects/phase-photos/${photo.id}`);
                void reloadPhotos();
              } catch (e) {
                await notify({ title: "Remove failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
              } finally {
                setBusy(false);
              }
            }}
            style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: "1px solid var(--hz-c-border)", background: "var(--hz-c-surface)", color: "var(--hz-dk-err, #a13a34)", fontSize: 12, lineHeight: 1, cursor: "pointer" }}
          >
            ×
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" multiple accept="image/*,.pdf,.mp4,.mov,.webm" style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files ?? []); for (const f of files) await uploadPhoto(f); if (fileRef.current) fileRef.current.value = ""; }} />
      {photoOpen && photoKey && (
        <MediaLightbox
          items={[{ r2_key: photoKey, content_type: mimeFromKey(photoKey), caption: photo?.caption ?? `${kind} photo` }]}
          index={0}
          onChange={() => {}}
          onClose={() => setPhotoOpen(false)}
          baseUrl="/api/projects/attachments"
          badge={kind}
        />
      )}
    </>
  );
}


function FloorPlans({
  projectId, stockTransfers, attachments, checklist, checklistAttachments, canWrite, crewPlanView, hidePlanTiles, canStockEdit, confirm, busy, setBusy, notify, reload,
}: {
  projectId: number;
  stockTransfers?: StockTransfer[];
  attachments?: ProjectAttachment[];
  checklist?: ChecklistItem[];
  checklistAttachments?: TaskAttachment[];
  canWrite: boolean;
  /** Owner 2026-09-15: crew see ONLY the Display tile (+ stock records). */
  crewPlanView?: boolean;
  /** Owner 2026-07-23: hide the Unfilled+Filled plan tiles (ops/office cohort
   *  — floorplans are for sales/SD/mgt/BD only); 3D/2D/banner/stock stay. */
  hidePlanTiles?: boolean;
  /** Owner 2026-07-23 purchaser view: upload/remove on the Stock Out Transfer
   *  Record straight from this card (attaches to the checklist task). */
  canStockEdit?: boolean;
  confirm?: ConfirmFn;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  reload: () => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const transfers = stockTransfers ?? [];
  // Approve/Reject on the reviewable Floor-Plans docs (owner 2026-07-29): Stock
  // Out Transfer Record (stock_transfer.approve), 3D / 2D Design + Display Floor
  // Plan (no perm → submit-then-review). Shared gate/buttons with the doc cards.
  const { user, can } = useAuth();
  const prompt = usePrompt();
  // Owner 2026-08-24: "display floorplan i cant remove existing file using
  // mobile". These tiles were VIEW-only — tap opens the lightbox and that was
  // the whole interaction — while the tasklist rows that carry the file chips
  // (with their ×) are hidden for every mobile cohort. So on a phone there was
  // no way to remove, or replace, a plan already uploaded. Owner 2026-09-03:
  // every user may remove a file from their own task, so this is now the card's
  // own write gate alone — projects.manage no longer required.
  const canDeleteFiles = canWrite;
  const itemByPrefix = (prefix: RegExp): ChecklistItem | undefined =>
    (checklist ?? []).find((it) => prefix.test((it.title || "").trim()));
  const threeDItem = itemByPrefix(/^3d\s*(design|render)/i);
  const twoDItem = itemByPrefix(/^2d\s*design/i);
  const displayItem = itemByPrefix(/^display\s*floor\s*plan/i);
  const blankItem = itemByPrefix(/^blank\s*floor\s*plan/i);
  const filledItem = itemByPrefix(/^filled\s*floor\s*plan/i);
  const stockOutItem = itemByPrefix(/^stock\s*out\s*transfer/i);

  const plans = (attachments ?? []).filter((a) => (a.category || "").toLowerCase() === "floorplan");
  const taskPlanAtts = (prefix: RegExp): TaskAttachment[] => {
    const ids = new Set(
      (checklist ?? []).filter((it) => prefix.test((it.title || "").trim())).map((it) => it.id)
    );
    return (checklistAttachments ?? []).filter((a) => !a.archived_at && ids.has(a.item_id));
  };
  const asMedia = (a: TaskAttachment): MediaItem => ({
    r2_key: a.r2_key,
    content_type: a.mime_type ?? mimeFromKey(a.r2_key),
    caption: a.file_name,
  });
  const taskPlanFiles = (prefix: RegExp): MediaItem[] => taskPlanAtts(prefix).map(asMedia);
  const legacyItem = (a: ProjectAttachment | undefined): MediaItem[] => {
    const k = a ? pick(a.r2_key, a.r2Key) : undefined;
    return a && k
      ? [{ r2_key: k, content_type: pick(a.mime_type, a.mimeType) ?? mimeFromKey(k), caption: pick(a.file_name, a.fileName) }]
      : [];
  };
  const unfilledAtts = taskPlanAtts(/^blank\s*floor\s*plan/i);
  const filledAtts = taskPlanAtts(/^filled\s*floor\s*plan/i);
  const unfilledFiles = unfilledAtts.length ? unfilledAtts.map(asMedia) : legacyItem(plans[0]);
  const filledFiles = filledAtts.length ? filledAtts.map(asMedia) : legacyItem(plans[1]);
  // Owner 2026-07-23: 3D + 2D design tiles join this card (view/download via
  // the lightbox) — their booth-layout tasklist rows are gone on mobile.
  const threeDAtts = taskPlanAtts(/^3d\s*(design|render)/i);
  const twoDAtts = taskPlanAtts(/^2d\s*design/i);
  const threeDFiles = threeDAtts.map(asMedia);
  const twoDFiles = twoDAtts.map(asMedia);
  // Black banner (owner 2026-07-17 v2): shows the "Display Floor Plan" task
  // attachments in the lightbox (which carries a Download button). Was the 3D
  // placeholder, then briefly wired to 3D Design; the owner wants the booth's
  // display floorplan here instead.
  const displayPlanAtts = taskPlanAtts(/^display\s*floor\s*plan/i);
  const displayPlanFiles = displayPlanAtts.map(asMedia);
  const taskIdByPrefix = (prefix: RegExp): number | null =>
    (checklist ?? []).find((it) => prefix.test((it.title || "").trim()))?.id ?? null;
  // Purchaser stock-out edit (owner 2026-07-23) — uploads land on the Stock
  // Out Transfer Record task.
  const stockOutUploadTaskId = taskIdByPrefix(/^stock\s*out\s*transfer/i);
  const stockRef = useRef<HTMLInputElement | null>(null);
  const uploadStockOut = async (file: File) => {
    if (stockOutUploadTaskId == null) return;
    if (file.size > 10 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 10MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      await api.putBinary(
        `/api/projects/checklist/${stockOutUploadTaskId}/attachments?ext=${encodeURIComponent(ext)}&name=${encodeURIComponent(file.name)}`,
        buf,
        file.type || "application/octet-stream",
      );
      await autoSubmitReviewable(stockOutUploadTaskId, stockOutItem?.title ?? "Stock Out Transfer Record");
      reload();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (stockRef.current) stockRef.current.value = "";
    }
  };
  const stockOutAtts = (() => {
    const dirById = new Map(
      (checklist ?? [])
        .filter((it) => /^stock\s*(out|in)\s*transfer/i.test((it.title || "").trim()))
        .map((it) => [it.id, /^stock\s*in/i.test((it.title || "").trim()) ? "IN" : "OUT"] as const)
    );
    return (checklistAttachments ?? [])
      .filter((a) => !a.archived_at && dirById.has(a.item_id))
      .map((a) => ({ ...a, dir: dirById.get(a.item_id) ?? "OUT" }));
  })();
  // Plan uploads — ONE path for every tile (owner 2026-09-30: "task mana yang
  // user boleh edit ... sini tak ada icon upload utk owner" — only Filled and
  // Display had upload wired; 3D / 2D / Unfilled gave an editor no way to put
  // a file on the task from the phone). Each tile carries its checklist task;
  // the button attaches there, exactly like the doc cards, and reviewable
  // titles auto-submit so the approver's Approve/Reject reappear.
  const planUpRef = useRef<HTMLInputElement | null>(null);
  const pendingPlanRef = useRef<{ taskId: number; title: string | null } | null>(null);
  const startPlanUpload = (task: ChecklistItem | undefined) => {
    if (!task) return;
    pendingPlanRef.current = { taskId: task.id, title: task.title };
    planUpRef.current?.click();
  };
  const uploadPlanFile = async (file: File) => {
    const pending = pendingPlanRef.current;
    pendingPlanRef.current = null;
    if (!pending) return;
    if (file.size > 10 * 1024 * 1024) {
      await notify({ title: "File too large", body: "Max 10MB.", tone: "error" });
      return;
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!ext) {
      await notify({ title: "Missing extension", body: "The file needs an extension.", tone: "error" });
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      await api.putBinary(
        `/api/projects/checklist/${pending.taskId}/attachments?ext=${encodeURIComponent(ext)}&name=${encodeURIComponent(file.name)}`,
        buf,
        file.type || "application/octet-stream",
      );
      await autoSubmitReviewable(pending.taskId, pending.title);
      reload();
    } catch (e) {
      await notify({ title: "Upload failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
      if (planUpRef.current) planUpRef.current.value = "";
    }
  };
  const [planView, setPlanView] = useState<{ items: MediaItem[]; idx: number } | null>(null);
  const [docView, setDocView] = useState<MediaItem | null>(null);

  return (
    <details className="pacc">
      <summary>
        <span className="psec-t">Floor plans &amp; layout</span>
        {transfers.length > 0 && <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--hz-c-ink-soft)" }}>{transfers.length} transfer{transfers.length === 1 ? "" : "s"}</span>}
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
      </summary>
      <div className="pbody">
        {/* Owner 2026-09-30 (B2 layout): the plan docs render like every other
            document — stacked full-width blocks, each file a large preview
            (file name chipped on, tap → lightbox, × for editors). Order is
            Display → 3D → 2D → Unfilled → Filled. Which blocks a cohort sees
            is ONE rule in MobilePmsFloorPlanTiles.ts: crew = Display only
            (owner 2026-09-15); ops/office lose the two plan tiles (owner
            2026-07-23: sales/SD/mgt/BD only). */}
        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {([
            { key: "Display", label: "Display floor plan", files: displayPlanFiles, atts: displayPlanAtts, badge: "PLAN", bg: "var(--hz-dk-warning-bg, #f3ece0)", col: "var(--hz-dk-accent, #a16a2e)", item: displayItem, task: displayItem },
            { key: "3D Design", label: "3D Design", files: threeDFiles, atts: threeDAtts, badge: "3D", bg: "var(--hz-dk-learning-soft, #e9e6f4)", col: "var(--hz-dk-learning, #5b4b8a)", item: threeDItem, task: threeDItem },
            { key: "2D Design", label: "2D Design", files: twoDFiles, atts: twoDAtts, badge: "2D", bg: "var(--hz-dk-learning-soft, #e2ecf5)", col: "var(--hz-dk-learning, #2f5c8a)", item: twoDItem, task: twoDItem },
            { key: "Unfilled", label: "Unfilled plan", files: unfilledFiles, atts: unfilledAtts, badge: "DRAFT", bg: "var(--hz-dk-warning-bg, #f6efd9)", col: "var(--hz-dk-warning-text, #6e4d12)", item: undefined, task: blankItem },
            { key: "Filled", label: "Filled plan", files: filledFiles, atts: filledAtts, badge: "PLACED", bg: "var(--hz-dk-synced-bg, #e2f0e9)", col: "var(--hz-dk-synced, #2f8a5b)", item: undefined, task: filledItem },
          ] as const).filter((t) => floorPlanTileVisible(t.key, { crewPlanView, hidePlanTiles })).map((t) => {
            const files = t.files;
            // Display / 3D / 2D are reviewable (owner 2026-07-29); the
            // Unfilled / Filled plan tiles are not.
            const tileItem = t.item;
            const tileCanReview = checklistReviewVisible(user?.permissions, tileItem, files.length > 0);
            const removable = canDeleteFiles && t.atts.length === files.length;
            return (
              <div key={t.key} style={{ border: "1px solid var(--hz-c-border)", borderRadius: 12, background: "var(--hz-c-surface)", padding: "10px 11px", display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 800, color: "var(--hz-c-ink)", marginRight: "auto" }}>{t.label}</span>
                  {tileItem && <ReviewBadge reviewStatus={tileItem.review_status} item={tileItem} hasFiles={files.length > 0} />}
                  <span className="rbadge" style={{ background: files.length ? t.bg : "var(--hz-dk-surface-2, #f0f1ed)", color: files.length ? t.col : "var(--hz-c-ink-soft)" }}>
                    {files.length ? `${t.badge}${files.length > 1 ? ` · ${files.length}` : ""}` : "NONE"}
                  </span>
                </div>
                {files.map((f, i) => (
                  <BigFilePreview
                    key={t.atts[i]?.id ?? `${t.key}-${i}`}
                    media={f}
                    busy={busy}
                    onOpen={() => setPlanView({ items: files, idx: i })}
                    onRemove={removable
                      ? () => void removeChecklistAttachment(t.atts[i], { confirm, notify, setBusy, reload })
                      : undefined}
                  />
                ))}
                {files.length === 0 && (
                  <div
                    role={canWrite && t.task ? "button" : undefined}
                    tabIndex={canWrite && t.task ? 0 : undefined}
                    onClick={() => { if (canWrite && t.task && !busy) startPlanUpload(t.task); }}
                    onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && canWrite && t.task && !busy) { e.preventDefault(); startPlanUpload(t.task); } }}
                    style={{ border: "1px dashed var(--hz-c-border)", borderRadius: 9, padding: "13px 10px", textAlign: "center", fontSize: 11, color: "var(--hz-c-ink-soft)", ...(canWrite && t.task ? { cursor: "pointer" } : {}) }}
                  >
                    {canWrite && t.task ? "No file yet — tap to upload" : "No file yet"}
                  </div>
                )}
                {/* Owner 2026-09-30: EVERY plan task an editor may write shows
                    its upload button (icon included) — 3D / 2D / Unfilled had
                    none, so the owner had no way to put a file on them here. */}
                {canWrite && t.task && (
                  <button
                    className="tinybtn"
                    style={{ width: "100%", padding: "8px 9px", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}
                    disabled={busy}
                    onClick={() => startPlanUpload(t.task)}
                  >
                    <UploadGlyph />
                    {files.length ? "+ Add / replace" : "Upload"}
                  </button>
                )}
                {tileCanReview && tileItem && (
                  <ReviewButtons item={tileItem} busy={busy} setBusy={setBusy} prompt={prompt} notify={notify} reload={reload} />
                )}
              </div>
            );
          })}
        </div>
        <input ref={planUpRef} type="file" multiple accept="image/*,.pdf" style={{ display: "none" }} onChange={async (e) => { const files = Array.from(e.target.files ?? []); for (const f of files) await uploadPlanFile(f); if (planUpRef.current) planUpRef.current.value = ""; }} />

        <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", margin: "10px 0 6px" }}>Stock transfer record</div>
        {stockOutAtts.length === 0 && <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)", marginBottom: 8 }}>No stock transfer recorded yet.</div>}
        {stockOutAtts.length > 0 && (
          <div style={{ border: "1px solid var(--hz-c-border-subtle)", borderRadius: 10, overflow: "hidden", marginBottom: 8 }}>
            {stockOutAtts.map((a, i) => (
              <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 11px", borderTop: i === 0 ? "none" : "1px solid var(--hz-dk-border-subtle, #eceee9)", flexWrap: "wrap" }}>
                {/* Owner 2026-07-31: show the record itself, not just its file
                    name — a tappable thumbnail opens the same viewer as View.
                    Non-images (PDFs) keep the hatched placeholder. */}
                <span
                  role="button"
                  onClick={() => setDocView({ r2_key: a.r2_key, content_type: a.mime_type ?? mimeFromKey(a.r2_key), caption: a.file_name ?? "Stock transfer record" })}
                  style={{ flex: "none", width: 54, height: 44, borderRadius: 7, overflow: "hidden", border: "1px solid var(--hz-c-border-subtle)", cursor: "pointer", display: "block" }}
                >
                  {/^image\//.test(a.mime_type ?? mimeFromKey(a.r2_key) ?? "")
                    ? <R2Thumb r2Key={a.r2_key} style={{ width: 54, height: 44 }} />
                    : <span className="ph" style={{ display: "block", width: 54, height: 44 }} />}
                </span>
                <span className="rbadge" style={a.dir === "IN"
                  ? { background: "var(--hz-dk-surface-2, #e2ecf5)", color: "var(--hz-dk-learning, #2f5c8a)" }
                  : { background: "var(--hz-c-synced-bg)", color: "var(--hz-c-synced)" }}>{a.dir}</span>
                <span style={{ flex: 1, minWidth: 80, fontSize: 11, color: "var(--hz-c-ink-secondary)" }}>
                  {[a.file_name || "Record", a.uploader_name || null, a.uploaded_at ? dm(a.uploaded_at) : null].filter(Boolean).join(" · ")}
                </span>
                <button
                  className="tinybtn"
                  onClick={() => setDocView({ r2_key: a.r2_key, content_type: a.mime_type ?? mimeFromKey(a.r2_key), caption: a.file_name ?? "Stock transfer record" })}
                >
                  View
                </button>
                {canStockEdit && (
                  <button
                    className="tinybtn"
                    disabled={busy}
                    aria-label={`Remove ${a.file_name || "record"}`}
                    style={{ color: "var(--hz-dk-err, #a13a34)" }}
                    onClick={async () => {
                      if (confirm && !(await confirm({ title: `Remove ${a.file_name || "this record"}?`, confirmLabel: "Remove", danger: true }))) return;
                      setBusy(true);
                      try {
                        await api.del(`/api/projects/checklist/attachments/${a.id}`);
                        reload();
                      } catch (e) {
                        await notify({ title: "Remove failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
                      } finally { setBusy(false); }
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {/* Stock Out Transfer Record review (owner 2026-07-29) — approve/reject
            for a stock_transfer.approve holder once a record is uploaded. */}
        {stockOutItem && (() => {
          const stockOutHasFiles = (checklistAttachments ?? []).some((a) => !a.archived_at && a.item_id === stockOutItem.id);
          // Owner 2026-07-31: the STATE is shown to every viewer (approved /
          // pending / not approved) — only the buttons stay approver-gated. An
          // empty record still renders nothing.
          if (!stockOutHasFiles && !stockOutItem.review_status) return null;
          return (
            <div style={{ marginBottom: 8 }}>
              <div style={{ marginBottom: 4 }}><ReviewBadge reviewStatus={stockOutItem.review_status} item={stockOutItem} hasFiles={stockOutHasFiles} /></div>
              {checklistReviewVisible(user?.permissions, stockOutItem, stockOutHasFiles) && (
                <ReviewButtons item={stockOutItem} busy={busy} setBusy={setBusy} prompt={prompt} notify={notify} reload={reload} />
              )}
            </div>
          );
        })()}
        {/* Purchaser stock-out upload (owner 2026-07-23) — attaches to the
            Stock Out Transfer Record checklist task, same store the tasklist
            row used, so desktop and mobile stay one file set. */}
        {canStockEdit && stockOutUploadTaskId != null && (
          <>
            <button className="tinybtn" style={{ width: "100%", marginBottom: 8, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }} disabled={busy} onClick={() => stockRef.current?.click()}>
              <UploadGlyph />
              + Upload stock out transfer record
            </button>
            <input
              ref={stockRef}
              type="file"
              multiple
              accept="image/*,.pdf"
              style={{ display: "none" }}
              onChange={async (e) => { const files = Array.from(e.target.files ?? []); for (const f of files) await uploadStockOut(f); if (stockRef.current) stockRef.current.value = ""; }}
            />
          </>
        )}
        {planView && (
          <MediaLightbox
            items={planView.items}
            index={planView.idx}
            onChange={(i) => setPlanView((pv) => (pv ? { ...pv, idx: i } : pv))}
            onClose={() => setPlanView(null)}
            baseUrl="/api/projects/attachments"
            badge="Floor plan"
          />
        )}
        {docView && (
          <MediaLightbox
            items={[docView]}
            index={0}
            onChange={() => {}}
            onClose={() => setDocView(null)}
            baseUrl="/api/projects/attachments"
            badge="Stock transfer"
          />
        )}
      </div>
    </details>
  );
}

function QuickTotalSalesField({
  projectId, current, busy, setBusy, notify, reload,
}: {
  projectId: number;
  current: number | null;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  reload: () => void;
}) {
  const [val, setVal] = useState(current != null ? String(current) : "");
  useEffect(() => {
    setVal(current != null ? String(current) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const save = async () => {
    const trimmed = val.trim();
    if (trimmed === "") return;
    const n = parseFloat(trimmed);
    if (!Number.isFinite(n) || n < 0) {
      await notify({ title: "Invalid amount", body: "Enter a valid total sales amount.", tone: "error" });
      return;
    }
    if (current != null && Math.abs(n - current) < 0.005) return;
    setBusy(true);
    try {
      await api.patch(`/api/projects/${projectId}/finance`, { total_sales: n });
      reload();
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <label style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11, display: "block" }}>
      <span className="pkv-l">Total sales (RM)</span>
      <input
        className="fld-i money"
        type="number"
        inputMode="decimal"
        value={val}
        placeholder="—"
        disabled={busy}
        onChange={(e) => setVal(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        style={{ marginTop: 4, width: "100%", boxSizing: "border-box" }}
      />
    </label>
  );
}

function QuickRentalField({
  projectId, lines, busy, setBusy, notify, reload,
}: {
  projectId: number;
  lines: FinanceLine[];
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  reload: () => void;
}) {
  const existing = lines.filter(
    (l) => (l.kind ?? "").toLowerCase() === "cost"
      && (l.category ?? "").trim() === "rental"
      && !pick(l.auto_source, l.autoSource)
      && !l.source,
  );
  const fromBooks = lines.filter((l) => (l.kind ?? "").toLowerCase() === "cost" && l.source === "books" && l.category === "rental");
  const current = existing.reduce((s, l) => s + (l.amount || 0), 0);
  const [val, setVal] = useState(current ? String(current) : "");
  useEffect(() => {
    setVal(current ? String(current) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);

  const save = async () => {
    const trimmed = val.trim();
    const n = trimmed === "" ? 0 : parseFloat(trimmed);
    if (isNaN(n) || n < 0) {
      await notify({ title: "Invalid amount", body: "Enter a valid rental amount.", tone: "error" });
      return;
    }
    if (Math.abs(n - current) < 0.005) return;
    setBusy(true);
    try {
      if (n <= 0) {
        for (const l of existing) await api.del(`/api/projects/finance/lines/${l.id}`);
      } else if (existing.length === 1) {
        await api.patch(`/api/projects/finance/lines/${existing[0].id}`, { amount: n });
      } else {
        for (const l of existing) await api.del(`/api/projects/finance/lines/${l.id}`);
        await api.post(`/api/projects/${projectId}/finance/lines`, {
          kind: "cost", category: "rental", amount: n, description: "Rental",
        });
      }
      reload();
    } catch (e) {
      await notify({ title: "Failed", body: e instanceof Error ? e.message : "Please try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  if (fromBooks.length > 0) {
    return (
      <div style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11 }}>
        <span className="pkv-l">Rental (RM) · From the books</span>
        <div className="money" style={{ fontSize: 15, fontWeight: 700, color: "var(--hz-c-ink)", marginTop: 4 }}>
          {formatCurrency(fromBooks.reduce((s, l) => s + (l.amount || 0), 0))}
        </div>
        <div style={{ fontSize: 10, color: "var(--hz-c-ink-soft)", marginTop: 2 }}>{[...new Set(fromBooks.map((l) => l.doc_no).filter(Boolean))].join(", ")}</div>
      </div>
    );
  }

  return (
    <label style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11, display: "block" }}>
      <span className="pkv-l">Rental (RM)</span>
      <input
        className="fld-i money"
        type="number"
        inputMode="decimal"
        value={val}
        placeholder="—"
        disabled={busy}
        onChange={(e) => setVal(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        style={{ marginTop: 4, width: "100%", boxSizing: "border-box" }}
      />
    </label>
  );
}

function FinancialSnapshot({
  projectId, finance, lines, pnl, forecast, canWrite, busy, setBusy, notify, reload,
}: {
  projectId: number;
  finance: NonNullable<ProjectDetail["finance"]>;
  lines?: FinanceLine[];
  pnl: EventPnl | null;
  /** The three layers (owner 2026-11-18); null = actuals only. */
  forecast: DetailForecast | null;
  canWrite: boolean;
  busy: boolean;
  setBusy: SetBusy;
  notify: NotifyFn;
  reload: () => void;
}) {
  const [receipt, setReceipt] = useState<MediaItem | null>(null);
  const openReceipt = (line: FinanceLine) => {
    const key = pick(line.r2_key, line.r2Key);
    if (!key) return;
    setReceipt({ r2_key: key, content_type: mimeFromKey(key), caption: pick(line.file_name, line.fileName) ?? "Receipt" });
  };

  const allLines = lines ?? [];
  const costLines = allLines.filter((l) => (l.kind ?? "").toLowerCase() === "cost");
  const sales = forecast ? forecast.lines.sales.amount : pnl ? pnl.by_sales.sales : finance.total_sales ?? 0;
  const cost = forecast ? forecast.totals.total_cost.amount : pnl ? pnl.by_sales.totalCost :
    (finance.rental ?? 0) +
    (finance.contractor_cost ?? 0) +
    (finance.license_fee ?? 0) +
    (finance.misc_cost ?? 0) -
    (finance.deposit_refund ?? 0);
  const net = sales - cost;
  const marginPct = sales > 0 ? (net / sales) * 100 : null;
  const netColor = net >= 0 ? "var(--hz-dk-synced, #2f8a5b)" : "var(--hz-dk-err, #b23a3a)";

  return (
    <details className="pacc fin-only" open>
      <summary>
        {/* Title + the live net so the collapsed header still carries the
            headline number. The old "Owner / Director only" badge is gone
            (owner 2026-07-23): visibility is role-gated in code now
            (owner/BD/weisiang/finance edit, sales directors view), so the
            label was stale and read as noise to the people allowed in. */}
        <span className="psec-t" style={{ color: "var(--hz-dk-warning-text, #8a4b12)" }}>P&amp;L (finance)</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: netColor, marginLeft: "auto" }}>Net {formatCurrency(net)}</span>
        <svg className="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
      </summary>
      <div className="pbody">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <div style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11 }}>
            <div className="pkv-l">Total sales</div>
            <div className="money" style={{ fontSize: 16, fontWeight: 800, color: "var(--hz-c-ink)", marginTop: 3 }}>{formatCurrency(sales)}</div>
          </div>
          <div style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11 }}>
            <div className="pkv-l">Total cost</div>
            <div className="money" style={{ fontSize: 16, fontWeight: 800, color: "var(--hz-c-ink)", marginTop: 3 }}>{formatCurrency(cost)}</div>
          </div>
          <div style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11 }}>
            <div className="pkv-l">Net profit</div>
            <div className="money" style={{ fontSize: 16, fontWeight: 800, color: netColor, marginTop: 3 }}>{formatCurrency(net)}</div>
          </div>
          <div style={{ background: "var(--hz-c-surface-2)", borderRadius: 10, padding: 11 }}>
            <div className="pkv-l">Margin</div>
            <div className="money" style={{ fontSize: 16, fontWeight: 800, color: netColor, marginTop: 3 }}>{marginPct == null ? "—" : `${marginPct.toFixed(1)}%`}</div>
          </div>
        </div>
        {/* The lines in three layers (owner 2026-11-18): Last event, Forecast, Actual. */}
        {forecast && (
          <>
            <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", margin: "12px 0 6px" }}>
              Snapshot by Total Sales{forecast.estimated ? " · includes estimates" : ""}
            </div>
            {forecast.last_event_error && <div style={{ fontSize: 11, color: "var(--hz-dk-err, #b23a3a)", marginBottom: 6 }}>The last event&apos;s figures could not be read: {forecast.last_event_error}</div>}
            <MobileForecastLines projectId={projectId} layers={forecast} canWrite={canWrite} reload={reload} />
          </>
        )}
        {/* The second P&L (owner 2026-10-16): the Sales Orders opened at the fair. */}
        {pnl?.by_so && (
          <div style={{ fontSize: 11, color: "var(--hz-dk-ink-muted, #6b7064)", marginTop: 8 }}>
            By Sales Orders ({pnl.so_count}): sales {formatCurrency(pnl.by_so.sales)} · cost {formatCurrency(pnl.by_so.totalCost)} · net{" "}
            <span style={{ fontWeight: 700, color: pnl.by_so.netProfit >= 0 ? "var(--hz-c-synced)" : "var(--hz-c-err)" }}>{formatCurrency(pnl.by_so.netProfit)}</span>
          </div>
        )}
        {canWrite && (
          <>
            <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", margin: "12px 0 6px" }}>Quick edit</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <QuickTotalSalesField projectId={projectId} current={finance.total_sales ?? null} busy={busy} setBusy={setBusy} notify={notify} reload={reload} />
              <QuickRentalField projectId={projectId} lines={allLines} busy={busy} setBusy={setBusy} notify={notify} reload={reload} />
            </div>
          </>
        )}

        <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--hz-c-ink-soft)", margin: "12px 0 6px" }}>Cost lines</div>
        {costLines.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--hz-c-ink-soft)" }}>No cost lines yet.</div>
        ) : (
          <div style={{ border: "1px solid var(--hz-dk-border-subtle, #eceee9)", borderRadius: 10, overflow: "hidden" }}>
            {costLines.map((line, i) => {
              const auto = !!pick(line.auto_source, line.autoSource);
              const fromBooks = line.source === "books";
              const receiptKey = pick(line.r2_key, line.r2Key);
              return (
                <div key={line.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 12px", borderTop: i === 0 ? "none" : "1px solid var(--hz-dk-border-subtle, #eceee9)", flexWrap: "wrap" }}>
                  <span style={{ flex: 1, minWidth: 90, fontSize: 12, color: "var(--hz-c-ink-secondary)" }}>
                    {line.description || ledgerCategoryLabel(line.category)}
                    {auto && <span style={{ marginLeft: 5, fontSize: 9, color: "var(--hz-c-ink-soft)" }}>auto</span>}
                    {fromBooks && <span style={{ marginLeft: 5, fontSize: 9, color: "var(--hz-dk-warning-text, #8a4b12)" }}>Booked {line.doc_no}</span>}
                  </span>
                  <span className="money" style={{ fontSize: 12, fontWeight: 700 }}>{formatCurrency(line.amount)}</span>
                  {receiptKey && <button className="tinybtn" disabled={busy} onClick={() => openReceipt(line)}>Receipt</button>}
                </div>
              );
            })}
            <div style={{ display: "flex", justifyContent: "space-between", padding: "9px 12px", borderTop: "1px solid var(--hz-dk-border-subtle, #eceee9)", fontSize: 12, fontWeight: 700, color: "var(--hz-c-ink)", background: "var(--hz-c-surface-2)" }}>
              <span>Net profit{marginPct != null ? ` (${marginPct.toFixed(1)}%)` : ""}</span>
              <span className="money" style={{ color: netColor }}>{formatCurrency(net)}</span>
            </div>
          </div>
        )}
        {receipt && (
          <MediaLightbox
            items={[receipt]}
            index={0}
            onChange={() => {}}
            onClose={() => setReceipt(null)}
            baseUrl="/api/projects/attachments"
            badge="Receipt"
          />
        )}
      </div>
    </details>
  );
}


function ListChip({ children }: { children: ReactNode }) {
  return (
    <span style={{ fontSize: 10, fontWeight: 700, color: "var(--hz-dk-ink-secondary, #5c6156)", background: "var(--hz-dk-surface-2, #f0f1ed)", border: "1px solid var(--line)", padding: "3px 8px", borderRadius: 7 }}>
      {children}
    </span>
  );
}

// Stage badge — shows the REAL backend stage (STAGE_LABEL[stage]) with a
// colour matching the desktop stageVariant, mapped onto the mobile badge
// palette (STAGE_TINT). draft=neutral/grey · setup=open/amber ·
// live+dismantle=in-progress/green · completed+closed=closed/grey ·
// cancelled=error/clay-red. Owner 2026-07-21: ONE standard badge everywhere
// (auto width, .spill padding, stage tint) — the detail header's bespoke gold
// "dark" variant is gone; the solid tinted pill is legible on the dark header.
// `lower` = the detail-header instance, which the owner's 2026-07-22 mockup
// shows lowercase ("setup"); same tint + shape, only the casing differs.
function StageBadge({ stage, lower }: { stage: string | null | undefined; lower?: boolean }) {
  const tint = STAGE_TINT[stageVariant(stage)];
  const label = stageLabel(stage);
  return (
    <span
      className="spill"
      style={{ flex: "none", background: tint.bg, color: tint.fg, border: "none", ...(lower ? { textTransform: "none" as const } : null) }}
    >
      {lower ? label.toLowerCase() : label}
    </span>
  );
}

// Owner's 2026-07-22 header mockup shows "Penang [Zanotti] MLE @ Pisa Spice
// Arena Convention Centre", not the ALL-CAPS string the DB stores — a
// display-only transform. Tokens whose letters run ≤3 chars stay verbatim
// (MLE, SD, C&C — the acronyms the mockup keeps uppercase); longer tokens are
// title-cased at their first letter so wrappers survive ([ZANOTTI] →
// [Zanotti], PISA → Pisa).
function titleCaseName(name: string): string {
  return name
    .split(" ")
    .map((word) => {
      const letters = word.replace(/[^A-Za-z]/g, "");
      if (letters.length <= 3) return word;
      const lower = word.toLowerCase();
      const i = lower.search(/[a-z]/);
      return i === -1 ? word : lower.slice(0, i) + lower[i].toUpperCase() + lower.slice(i + 1);
    })
    .join(" ");
}

function SectionStageBadge({ row }: { row: ProjectListRow }) {
  const active = row.active_section_name?.trim() || null;
  if (!active) return <StageBadge stage={row.stage} />;
  const total = row.sections_total ?? 0;
  const done = row.sections_complete ?? 0;
  const tint = STAGE_TINT.open;
  return (
    <span
      className="spill"
      style={{ flex: "none", background: tint.bg, color: tint.fg, border: "none" }}
      title={total > 0 ? `Current stage · ${done}/${total} sections complete` : "Current stage"}
    >
      {active}
      {total > 0 ? <span style={{ opacity: 0.6 }}> {done}/{total}</span> : null}
    </span>
  );
}

function MiniProgress({ pct }: { pct: number }) {
  const c = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: "none" }}>
      <span style={{ display: "block", width: 44, height: 5, borderRadius: 4, background: "var(--line)", overflow: "hidden" }}>
        <span style={{ display: "block", height: "100%", width: `${c}%`, background: c >= 100 ? "var(--green)" : "var(--brand)", borderRadius: 4 }} />
      </span>
      <span className="tnum" style={{ fontSize: 11, fontWeight: 700, color: "var(--brand-d)" }}>{c}%</span>
    </span>
  );
}

