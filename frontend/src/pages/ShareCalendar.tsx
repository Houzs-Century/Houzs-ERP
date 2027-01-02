// ----------------------------------------------------------------------------
// ShareCalendar — the public, NO-LOGIN calendar behind a share link.
//
//   /c/<token>   a booth CONTRACTOR's confirmed events
//   /b/<token>   a BRAND's confirmed events
//
// The unguessable token in the URL is the only credential (backend gates:
// routes/publicContractorCalendar.ts, routes/publicBrandCalendar.ts). Both
// modes are the same page; what differs is decided by the SERVER route the
// mode talks to, never by this file hiding a field:
//
//   contractor  tap an event → its UNFILLED floorplan, view + download;
//               export = Start, End, Venue, State, Organizer, Brand, Type, Booth, Size
//   region      /t/<token> — the transporter's link: every confirmed event in
//               the region's states (Sabah & Sarawak), whoever the contractor
//               is; tap an event → booth, its DISPLAY floorplan and its Stock
//               Out Transfer Record, view + download; export = the contractor
//               columns for the month on screen (owner 2026-12-10)
//   brand       tap an event → its DISPLAY floorplan, Size and Total Sales;
//               Export is a menu: "Event List" = the same columns + Total
//               Sales, with a Confidential footer naming the brand and the
//               generation time; "Display Floorplan" = a PDF, one page per
//               floorplan image, headed by the event and its dates (owner
//               2026-09-09, brand links ONLY — contractors keep Excel only)
//
// Owner 2026-09-08. Viewers navigate month by month (the owner removed the
// month/week toggle on 2026-09-09); there is no filter, no search, nothing
// editable. Opening a killed link gets the same "not valid" screen an unknown
// one does.
//
// Deliberately self-contained: its own tiny grid, no import from the giant
// Projects.tsx calendar, so the public bundle stays small.
// ----------------------------------------------------------------------------
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { combineAbortSignals } from "../lib/abort";
import { correlatedFetch } from "../lib/requestCorrelation";
import { fmtDate, fmtDateTime } from "../../../shared/src/vendor/shared/format";
import { formatCurrency } from "../lib/utils";
import { PDF_COMPRESS } from "../../../shared/src/vendor/scm/lib/pdf-options";
import { deliverPdfBlob } from "../vendor/scm/lib/pdf-common";
import { monthStart } from "../lib/dateRangePresets";
import { useFollowing, useToday } from "../hooks/useToday";

export type ShareMode = "contractor" | "brand" | "region";

type ShareEvent = {
  eventId: number;
  brand: string | null;
  organizer: string | null;
  state: string | null;
  venue: string | null;
  boothNo: string | null;
  startDate: string | null;
  endDate: string | null;
  name: string | null;
};
type ShareData = { contractor?: string; brand?: string; region?: string; exportScope?: "month" | "year"; events: ShareEvent[] };
type ShareFile = { fileId: string; fileName: string; contentType: string | null; sizeBytes: number | null };
type DocSection = { segment: string; label: string };
type LoadedSection = DocSection & { files: ShareFile[]; remark: string | null };
/** A brand gets both; a contractor's route answers size only (owner 2026-09-09). */
type ShareFigures = { sizeSqm: number | null; totalSales?: number | null };
type ExportRow = {
  startDate: string | null;
  endDate: string | null;
  venue: string | null;
  state: string | null;
  organizer: string | null;
  brand: string | null;
  eventType: string | null;
  boothNo: string | null;
  sizeSqm: number | null;
  totalSales?: number | null;
};
type ExportBody = { contractor?: string; brand?: string; region?: string; generatedAt: string; rows: ExportRow[] };
type PlanEvent = {
  eventId: number;
  name: string | null;
  venue: string | null;
  boothNo: string | null;
  startDate: string | null;
  endDate: string | null;
  files: ShareFile[];
};
type PlanManifest = { brand: string; generatedAt: string; events: PlanEvent[] };
type PlanPage = { ev: PlanEvent; format: "JPEG" | "PNG" | "WEBP"; buf: ArrayBuffer; size: { w: number; h: number } | null };

const LINK_INVALID = "This link is not valid. Please ask Houzs for a current link.";
const LOAD_FAIL = "Could not load the schedule just now. Please try again in a moment.";
class LinkInvalidError extends Error {}
const readFailText = (error: Error | null) => (error instanceof LinkInvalidError ? LINK_INVALID : LOAD_FAIL);
const EXPORT_FAIL = "Could not prepare the export just now. Please try again in a moment.";

const apiBase = (): string =>
  (import.meta.env.VITE_API_URL as string) ||
  (import.meta.env.PROD ? "" : "https://autocount-sync-api.houzs-erp.workers.dev");

const API_SEGMENT: Record<ShareMode, string> = {
  contractor: "contractor-calendar",
  brand: "brand-calendar",
  region: "region-calendar",
};
const PANEL_SECTIONS: Record<ShareMode, DocSection[]> = {
  contractor: [{ segment: "floorplan", label: "Unfilled floorplan" }],
  brand: [{ segment: "floorplan", label: "Display floorplan" }],
  region: [
    { segment: "floorplan", label: "Display floorplan" },
    { segment: "stockout", label: "Stock out transfer record" },
    { segment: "schedule", label: "Setup & dismantle schedule" },
  ],
};
const PANEL_TITLE: Record<ShareMode, string> = {
  contractor: "Unfilled floorplan",
  brand: "Display floorplan",
  region: "Event documents",
};
const SUBTITLE: Record<ShareMode, string> = {
  contractor: "Confirmed events you are in charge of",
  brand: "Confirmed events for your brand",
  region: "All confirmed events in this region",
};
const POLL_MS = 5 * 60_000;
const READ_TIMEOUT_MS = 27_000;
const DAY = 86400000;

function readDeadline(): AbortSignal | undefined {
  try {
    return AbortSignal.timeout(READ_TIMEOUT_MS);
  } catch {
    return undefined;
  }
}

function parseDay(s: string | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
function dayNum(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function weekOf(d: Date): Date[] {
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - dow);
  return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}
function monthGrid(year: number, month: number): Date[] {
  const first = weekOf(new Date(year, month, 1))[0];
  return Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i));
}

type EventRange = { e: ShareEvent; start: number; end: number };
type Seg = { e: ShareEvent; startCol: number; span: number; lane: number; roundL: boolean; roundR: boolean };

function layoutWeek(week: Date[], ranges: EventRange[]): { segs: Seg[]; laneCount: number } {
  const weekStart = dayNum(week[0]);
  const weekEnd = dayNum(week[6]);
  const hits = ranges
    .filter((r) => r.end >= weekStart && r.start <= weekEnd)
    .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const tracks: boolean[][] = [];
  const segs: Seg[] = [];
  for (const r of hits) {
    const startCol = Math.round((Math.max(r.start, weekStart) - weekStart) / DAY);
    const endCol = Math.round((Math.min(r.end, weekEnd) - weekStart) / DAY);
    let lane = 0;
    for (; lane <= hits.length; lane++) {
      if (!tracks[lane]) tracks[lane] = [false, false, false, false, false, false, false];
      let free = true;
      for (let col = startCol; col <= endCol; col++) {
        if (tracks[lane][col]) { free = false; break; }
      }
      if (free) {
        for (let col = startCol; col <= endCol; col++) tracks[lane][col] = true;
        break;
      }
    }
    segs.push({ e: r.e, startCol, span: endCol - startCol + 1, lane, roundL: r.start >= weekStart, roundR: r.end <= weekEnd });
  }
  return { segs, laneCount: tracks.length };
}

function label(e: ShareEvent): string {
  const brand = e.brand ? `[${e.brand}] ` : "";
  return `${brand}${e.venue ?? e.name ?? "Event"}`;
}

function fmtSize(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fileKind(f: ShareFile): "image" | "pdf" | "other" {
  const t = (f.contentType ?? "").toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t.includes("pdf") || /\.pdf$/i.test(f.fileName)) return "pdf";
  if (/\.(png|jpe?g|gif|webp)$/i.test(f.fileName)) return "image";
  return "other";
}

function isoDay(s: string | null): string {
  return s ? s.slice(0, 10) : "";
}

function fmtSpan(start: string | null, end: string | null): string {
  const s = start ? fmtDate(start) : "";
  const e = end ? fmtDate(end) : "";
  return e && e !== s ? `${s} – ${e}` : s;
}

function pdfImageFormat(f: ShareFile): PlanPage["format"] | null {
  const t = (f.contentType ?? "").toLowerCase();
  if (t === "image/jpeg" || t === "image/jpg" || /\.jpe?g$/i.test(f.fileName)) return "JPEG";
  if (t === "image/png" || /\.png$/i.test(f.fileName)) return "PNG";
  if (t === "image/webp" || /\.webp$/i.test(f.fileName)) return "WEBP";
  return null;
}

async function imageSize(buf: ArrayBuffer, contentType: string): Promise<{ w: number; h: number } | null> {
  try {
    if (typeof createImageBitmap !== "function") return null;
    const bmp = await createImageBitmap(new Blob([buf], { type: contentType }));
    const size = { w: bmp.width, h: bmp.height };
    bmp.close();
    return size;
  } catch {
    return null;
  }
}

function drawPlanPage(doc: import("jspdf").jsPDF, p: PlanPage): void {
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const margin = 12;
  const title = p.ev.name ?? p.ev.venue ?? "Event";
  const sub = [fmtSpan(p.ev.startDate, p.ev.endDate), p.ev.name ? p.ev.venue : null, p.ev.boothNo ? `Booth ${p.ev.boothNo}` : null]
    .filter((s): s is string => !!s)
    .join("  ·  ");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text(title, margin, margin + 6, { maxWidth: W - margin * 2 });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(sub, margin, margin + 13, { maxWidth: W - margin * 2 });
  const top = margin + 20;
  const boxW = W - margin * 2;
  const boxH = H - top - margin;
  const ratio = p.size ? p.size.w / p.size.h : 4 / 3;
  let w = boxW;
  let h = w / ratio;
  if (h > boxH) {
    h = boxH;
    w = h * ratio;
  }
  doc.addImage(new Uint8Array(p.buf), p.format, margin + (boxW - w) / 2, top + (boxH - h) / 2, w, h);
}

export function ShareCalendar({ mode }: { mode: ShareMode }) {
  const token = window.location.pathname.split("/")[2] || "";
  const base = useMemo(
    () => `${apiBase()}/api/public/${API_SEGMENT[mode]}/${encodeURIComponent(token)}`,
    [mode, token],
  );
  const { data, dataUpdatedAt, error, isPending, refetch } = useQuery({
    queryKey: ["share-calendar", base],
    queryFn: async ({ signal }) => {
      const res = await correlatedFetch(base, { signal: combineAbortSignals(signal, readDeadline()) });
      if (res.status === 404) throw new LinkInvalidError();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as ShareData;
    },
    enabled: token !== "",
    staleTime: POLL_MS,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
    networkMode: "always",
    retry: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [failedRefresh, setFailedRefresh] = useState<{ listReadAt: number; text: string } | null>(null);
  const todayIso = useToday();
  const today = useMemo(() => parseDay(todayIso) ?? new Date(), [todayIso]);
  const [month, setMonth] = useFollowing(todayIso.slice(0, 7));
  const cursor = useMemo(() => ({ y: Number(month.slice(0, 4)), m: Number(month.slice(5, 7)) - 1 }), [month]);
  const [open, setOpen] = useState<ShareEvent | null>(null);
  const [sections, setSections] = useState<LoadedSection[] | null>(null);
  const [figures, setFigures] = useState<ShareFigures | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setFailedRefresh(null);
    const read = await refetch();
    if (read.isError) setFailedRefresh({ listReadAt: read.dataUpdatedAt, text: readFailText(read.error) });
    setRefreshing(false);
  }

  useEffect(() => {
    if (!open) return;
    const live = { current: true };
    setSections(null);
    setFigures(null);
    setPanelError(null);
    void (async () => {
      try {
        const eventUrl = `${base}/events/${open.eventId}`;
        const wanted = PANEL_SECTIONS[mode];
        const [figuresRes, ...fileRes] = await Promise.all([
          mode === "region" ? Promise.resolve(null) : correlatedFetch(eventUrl),
          ...wanted.map((s) => correlatedFetch(`${eventUrl}/${s.segment}`)),
        ]);
        const bodies = await Promise.all(fileRes.map(async (r) => (r.ok ? ((await r.json()) as { files: ShareFile[]; remark?: string | null }) : null)));
        const figuresBody = figuresRes?.ok ? ((await figuresRes.json()) as ShareFigures) : null;
        if (!live.current) return;
        if (bodies.some((b) => !b)) {
          setPanelError("Could not load this event just now. Please try again in a moment.");
          return;
        }
        setSections(wanted.map((s, i) => ({ ...s, files: bodies[i]?.files ?? [], remark: bodies[i]?.remark ?? null })));
        setFigures(figuresBody);
      } catch {
        if (live.current) setPanelError("Could not load this event just now. Please try again in a moment.");
      }
    })();
    return () => {
      live.current = false;
    };
  }, [open, base, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const ranges = useMemo<EventRange[]>(() => {
    const out: EventRange[] = [];
    for (const e of data?.events ?? []) {
      const s = parseDay(e.startDate);
      if (!s) continue;
      const en = parseDay(e.endDate) || s;
      out.push({ e, start: dayNum(s), end: dayNum(en) });
    }
    return out;
  }, [data]);

  const cells = useMemo(() => monthGrid(cursor.y, cursor.m), [cursor]);
  const weeks = useMemo<Date[][]>(() => {
    const out: Date[][] = [];
    for (let w = 0; w < 6; w++) out.push(cells.slice(w * 7, w * 7 + 7));
    return out;
  }, [cells]);
  const todayKey = dayNum(today);
  const monthLabel = new Date(cursor.y, cursor.m, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const weekdayNames = weeks[0].map((d) => d.toLocaleDateString("en-US", { weekday: "short" }));

  function prev() {
    setMonth(monthStart(`${month}-01`, -1).slice(0, 7));
  }
  function next() {
    setMonth(monthStart(`${month}-01`, 1).slice(0, 7));
  }
  function goToday() {
    setMonth(todayIso.slice(0, 7));
  }

  // Excel: the rows come from the server already scoped to this link AND to the
  // month on screen (owner 2026-09-09: "when chose september then click export
  // will export event on september only"); the browser only lays them out.
  const monthParam = () => `${cursor.y}-${String(cursor.m + 1).padStart(2, "0")}`;
  const fileStem = (party: string) => party.replace(/[\\/:*?"<>|]+/g, " ").trim() || "schedule";

  async function exportExcel() {
    setExporting(true);
    setExportError(null);
    try {
      // Owner 2026-09-09: three contractors' links export the whole YEAR on
      // screen (a Project Maintenance setting the server reports); the rest,
      // and every brand, the month on screen.
      const yearWide = mode === "contractor" && data?.exportScope === "year";
      const res = await correlatedFetch(yearWide ? `${base}/export?year=${cursor.y}` : `${base}/export?month=${monthParam()}`);
      if (!res.ok) {
        setExportError(EXPORT_FAIL);
        return;
      }
      const body = (await res.json()) as ExportBody;
      const XLSX = await import("../lib/xlsx-runtime");
      // Start and End are two columns holding the bare date, exactly as the
      // ERP's own project export writes them, so a filter on either works in
      // Excel (owner 2026-09-09: "easy to they filter on excel").
      const header: string[] = ["Start", "End", "Venue", "State", "Organizer", "Brand", "Type", "Booth", "Size (sqm)"];
      if (mode === "brand") header.push("Total Sales (RM)");
      const aoa: (string | number)[][] = [header];
      for (const r of body.rows) {
        const row: (string | number)[] = [
          isoDay(r.startDate),
          isoDay(r.endDate ?? r.startDate),
          r.venue ?? "",
          r.state ?? "",
          r.organizer ?? "",
          r.brand ?? "",
          r.eventType ?? "",
          r.boothNo ?? "",
          r.sizeSqm ?? "",
        ];
        if (mode === "brand") row.push(r.totalSales ?? "");
        aoa.push(row);
      }
      const party = body.brand ?? body.contractor ?? body.region ?? "";
      if (mode === "brand") {
        aoa.push([], [`Brand: ${party}`], [`Generated: ${fmtDateTime(body.generatedAt)}`], ["Confidential"]);
      }
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Schedule");
      XLSX.writeFileXLSX(wb, `${fileStem(party)} schedule ${yearWide ? String(cursor.y) : monthLabel}.xlsx`);
    } catch {
      setExportError(EXPORT_FAIL);
    } finally {
      setExporting(false);
    }
  }

  async function exportFloorplanPdf() {
    setExporting(true);
    setExportError(null);
    try {
      const res = await correlatedFetch(`${base}/floorplans?month=${monthParam()}`);
      if (!res.ok) {
        setExportError(EXPORT_FAIL);
        return;
      }
      const manifest = (await res.json()) as PlanManifest;
      const pages: PlanPage[] = [];
      for (const ev of manifest.events) {
        for (const f of ev.files) {
          const format = pdfImageFormat(f);
          if (!format) continue;
          const r = await correlatedFetch(`${base}/events/${ev.eventId}/floorplan/${encodeURIComponent(f.fileId)}`);
          if (!r.ok) continue;
          const buf = await r.arrayBuffer();
          pages.push({ ev, format, buf, size: await imageSize(buf, f.contentType ?? "") });
        }
      }
      if (!pages.length) {
        setExportError(`No display floorplan is uploaded for the events in ${monthLabel}.`);
        return;
      }
      const orient = (p: PlanPage) => (p.size && p.size.h > p.size.w ? "portrait" : "landscape");
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ ...PDF_COMPRESS, unit: "mm", format: "a4", orientation: orient(pages[0]) });
      pages.forEach((p, i) => {
        if (i > 0) doc.addPage("a4", orient(p));
        drawPlanPage(doc, p);
      });
      deliverPdfBlob(doc.output("blob"), `${fileStem(manifest.brand)} display floorplans ${monthLabel}.pdf`, "save");
    } catch {
      setExportError(EXPORT_FAIL);
    } finally {
      setExporting(false);
    }
  }

  if (token && isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-gray-500 dark:text-gray-400">
        Loading schedule…
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="max-w-sm text-center">
          <div className="text-lg font-semibold text-gray-800 dark:text-gray-200">Houzs Event Schedule</div>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{token ? readFailText(error) : "This link is missing its code."}</p>
        </div>
      </div>
    );
  }

  const party = data.contractor ?? data.brand ?? data.region ?? "";
  const eventCount = data.events.length;
  const navBtn = "h-9 rounded-md border border-gray-200 dark:border-white/10 bg-surface text-gray-600 dark:text-gray-400 hover:border-[#0F766E]";
  // Owner 2026-09-09: "export button color change to white" — same family as
  // the navigation buttons, not the teal of the event bars.
  const exportBtn = "h-9 rounded-md border border-gray-300 dark:border-white/10 bg-surface px-3 text-[12px] font-semibold text-gray-800 dark:text-gray-200 hover:border-[#0F766E] disabled:opacity-60";
  const menuItem = "block w-full px-3 py-2 text-[12px] hover:bg-gray-50 dark:hover:bg-white/5";

  return (
    <div className="min-h-screen bg-[#0F766E]/5 text-gray-900 dark:text-gray-200">
      <div className="mx-auto max-w-5xl px-3 py-4 sm:px-5 sm:py-6">
        <div className="mb-4 min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0F766E]">Houzs Event Schedule</div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-gray-200 sm:text-2xl">{party}</h1>
          <p className="mt-0.5 text-[12px] text-gray-500 dark:text-gray-400">
            {SUBTITLE[mode]} · {eventCount} total · view-only
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-secondary">
            <span role="status"><span key={dataUpdatedAt}>Last read {fmtDateTime(new Date(dataUpdatedAt))}</span></span>
            <button type="button" onClick={() => void refresh()} aria-disabled={refreshing} className={`${navBtn} px-3 font-semibold aria-disabled:opacity-60`}>
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          {failedRefresh?.listReadAt === dataUpdatedAt ? <p role="alert" className="mt-1 text-[12px] text-red-700 dark:text-red-300">Not refreshed, this is still the earlier list. {failedRefresh.text}</p> : null}
        </div>

        {/* Owner 2026-09-09: the export sits on the navigation row, at the right
            end where the Month/Week toggle used to be. */}
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <button type="button" onClick={prev} className={`${navBtn} w-9`} aria-label="Previous month">‹</button>
          <button type="button" onClick={next} className={`${navBtn} w-9`} aria-label="Next month">›</button>
          <button type="button" onClick={goToday} className={`${navBtn} px-3 text-[12px] font-semibold`}>Today</button>
          <div className="ml-1 text-[15px] font-bold text-gray-900 dark:text-gray-200">{monthLabel}</div>
          <div className="ml-auto text-right">
            {mode === "brand" ? (
              // Owner 2026-09-09: brand links choose the FILE — Event List is
              // always Excel, Display Floorplan is always PDF. Contractor links
              // keep the single Excel button below.
              <div ref={menuRef} className="relative inline-block text-left">
                <button
                  type="button"
                  onClick={() => setMenuOpen((o) => !o)}
                  disabled={exporting}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  className={`${exportBtn} inline-flex items-center gap-1.5`}
                >
                  {exporting ? "Preparing…" : "Export"}
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className="text-gray-500 dark:text-gray-400">
                    <path d="M1 3l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {menuOpen ? (
                  <div role="menu" className="absolute right-0 z-10 mt-1 w-60 overflow-hidden rounded-md border border-gray-200 dark:border-white/10 bg-surface text-left shadow-lg">
                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void exportExcel(); }} className={menuItem}>
                      <span className="block font-semibold text-gray-900 dark:text-gray-200">Event List</span>
                      <span className="block text-[11px] text-gray-500 dark:text-gray-400">Excel (.xlsx)</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void exportFloorplanPdf(); }} className={`${menuItem} border-t border-gray-100 dark:border-white/10`}>
                      <span className="block font-semibold text-gray-900 dark:text-gray-200">Display Floorplan</span>
                      <span className="block text-[11px] text-gray-500 dark:text-gray-400">PDF, one page per floorplan</span>
                    </button>
                  </div>
                ) : null}
              </div>
            ) : (
              <button type="button" onClick={() => void exportExcel()} disabled={exporting} className={exportBtn}>
                {exporting ? "Preparing…" : "Export to Excel"}
              </button>
            )}
            {exportError ? <p className="mt-1 text-[12px] text-red-700 dark:text-red-300">{exportError}</p> : null}
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border-2 border-slate-400 bg-surface shadow-md ring-1 ring-slate-900/5">
          <div className="grid grid-cols-7 border-b-2 border-slate-600 bg-slate-800">
            {weekdayNames.map((w) => (
              <div key={w} className="px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wide text-white">
                {w}
              </div>
            ))}
          </div>
          <div>
            {weeks.map((wk, wi) => {
              const { segs, laneCount } = layoutWeek(wk, ranges);
              const minH = Math.max(76, 24 + laneCount * 20 + 4);
              return (
                <div key={wi} className="relative grid grid-cols-7" style={{ minHeight: minH }}>
                  {wk.map((cell, ci) => {
                    const inMonth = cell.getMonth() === cursor.m;
                    const isToday = dayNum(cell) === todayKey;
                    return (
                      <div key={ci} className={`border-b border-r border-slate-200 dark:border-white/10 p-1 ${inMonth ? "bg-surface" : "bg-slate-50 dark:bg-white/5"}`}>
                        <div className={`text-right text-[11px] ${isToday ? "font-bold text-[#0F766E]" : inMonth ? "text-gray-500 dark:text-gray-400" : "text-gray-300 dark:text-gray-500"}`}>
                          {cell.getDate()}
                        </div>
                      </div>
                    );
                  })}
                  {segs.map((seg, si) => {
                    const booth = (seg.e.boothNo ?? "").trim();
                    return (
                      <div
                        key={si}
                        className="absolute px-[3px]"
                        style={{ left: `${(seg.startCol / 7) * 100}%`, width: `${(seg.span / 7) * 100}%`, top: 24 + seg.lane * 20 }}
                      >
                        <button
                          type="button"
                          onClick={() => setOpen(seg.e)}
                          className={`block w-full truncate bg-[#0F766E] px-1.5 py-[3px] text-left text-[9.5px] font-semibold leading-tight text-white hover:bg-[#0c5f59] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                            seg.roundL ? "rounded-l-md" : ""
                          } ${seg.roundR ? "rounded-r-md" : ""}`}
                          title={`${label(seg.e)}${seg.e.organizer ? " — " + seg.e.organizer : ""}${booth ? " — Booth " + booth : ""} — tap for details`}
                        >
                          {label(seg.e)}
                          {seg.e.organizer ? ` · ${seg.e.organizer}` : ""}
                          {booth ? ` · Booth ${booth}` : ""}
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>

        <p className="mt-3 text-center text-[11px] text-gray-400 dark:text-gray-500">
          Live schedule from Houzs · updates automatically · tap an event for details · this link is private to you
        </p>
      </div>

      {open ? (
        <EventPanel
          mode={mode}
          event={open}
          sections={sections}
          figures={figures}
          error={panelError}
          fileUrl={(s, f) => `${base}/events/${open.eventId}/${s.segment}/${encodeURIComponent(f.fileId)}`}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function EventPanel({
  mode,
  event,
  sections,
  figures,
  error,
  fileUrl,
  onClose,
}: {
  mode: ShareMode;
  event: ShareEvent;
  sections: LoadedSection[] | null;
  figures: ShareFigures | null;
  error: string | null;
  fileUrl: (s: DocSection, f: ShareFile) => string;
  onClose: () => void;
}) {
  const booth = (event.boothNo ?? "").trim();
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-event-title"
        className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-surface shadow-xl sm:rounded-2xl"
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-white/10 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-accent">{PANEL_TITLE[mode]}</div>
            <h2 id="share-event-title" className="truncate text-[15px] font-bold text-gray-900 dark:text-gray-200">
              {event.brand ? `[${event.brand}] ` : ""}
              {event.venue ?? event.name ?? "Event"}
            </h2>
            <div className="mt-0.5 text-[12px] text-gray-500 dark:text-gray-400">
              {booth ? `Booth ${booth} · ` : ""}
              {fmtSpan(event.startDate, event.endDate)}
              {event.organizer ? ` · ${event.organizer}` : ""}
            </div>
          </div>
          <button type="button" onClick={onClose} className="h-8 w-8 shrink-0 rounded-md border border-gray-200 dark:border-white/10 text-gray-600 dark:text-gray-400 hover:border-accent" aria-label="Close">×</button>
        </div>

        {/* Size and Booth for both parties (owner 2026-09-09: "size, booth
            number and floorplan"); money for the brand only, and the
            contractor's route never sends it. */}
        <dl className="flex flex-wrap gap-x-8 gap-y-2 border-b border-slate-200 dark:border-white/10 px-4 py-3 text-[13px]">
          {mode === "region" ? null : (
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Size</dt>
              <dd className="font-semibold text-gray-900 dark:text-gray-200">{figures?.sizeSqm != null ? `${figures.sizeSqm} sqm` : "—"}</dd>
            </div>
          )}
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Booth</dt>
            <dd className="font-semibold text-gray-900 dark:text-gray-200">{booth || "—"}</dd>
          </div>
          {mode === "brand" ? (
            <div>
              <dt className="text-[11px] uppercase tracking-wide text-gray-500 dark:text-gray-400">Total sales</dt>
              <dd className="font-semibold text-gray-900 dark:text-gray-200">{figures?.totalSales != null ? formatCurrency(figures.totalSales) : "—"}</dd>
            </div>
          ) : null}
        </dl>

        <div className="px-4 py-3">
          {error ? (
            <p className="text-[13px] text-red-700 dark:text-red-300">{error}</p>
          ) : sections === null ? (
            <p className="text-[13px] text-gray-500 dark:text-gray-400">{mode === "region" ? "Loading documents…" : "Loading floorplan…"}</p>
          ) : (
            <div className="space-y-5">
              {sections.map((s) => (
                <section key={s.segment}>
                  {sections.length > 1 ? (
                    <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{s.label}</h3>
                  ) : null}
                  {s.remark ? (
                    <div className="mb-3 rounded-lg border border-slate-200 dark:border-white/10 p-3">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">Remark</div>
                      <p className="mt-1 whitespace-pre-wrap text-[13px] text-gray-900 dark:text-gray-200">{s.remark}</p>
                    </div>
                  ) : null}
                  {s.files.length === 0 && s.remark ? null : s.files.length === 0 ? (
                    <p className="text-[13px] text-gray-500 dark:text-gray-400">
                      No {s.label.toLowerCase()} has been uploaded for this event yet. Please check back later or ask Houzs.
                    </p>
                  ) : (
                    <ul className="space-y-4">
                      {s.files.map((f) => {
                        const url = fileUrl(s, f);
                        const kind = fileKind(f);
                        return (
                          <li key={f.fileId} className="rounded-lg border border-slate-200 dark:border-white/10 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-gray-900 dark:text-gray-200" title={f.fileName}>{f.fileName}</div>
                                <div className="text-[11px] text-gray-500 dark:text-gray-400">{fmtSize(f.sizeBytes)}</div>
                              </div>
                              <div className="flex gap-2">
                                <a href={url} target="_blank" rel="noopener noreferrer" className="rounded-md border border-gray-200 dark:border-white/10 bg-surface px-3 py-1.5 text-[12px] font-semibold text-gray-700 dark:text-gray-200 hover:border-accent">View</a>
                                <a href={`${url}?download=1`} className="rounded-md bg-[#0F766E] px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-[#0c5f59]">Download</a>
                              </div>
                            </div>
                            {kind === "image" ? (
                              <img src={url} alt={f.fileName} className="mt-3 max-h-[60vh] w-full rounded-md object-contain" />
                            ) : kind === "pdf" ? (
                              <iframe src={url} title={f.fileName} className="mt-3 h-[60vh] w-full rounded-md border border-slate-200 dark:border-white/10" />
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
