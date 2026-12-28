import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDate } from "../../lib/utils";
import { DateField } from "../../vendor/scm/components/DateField";
import { deliverPdfBlob } from "../../vendor/scm/lib/pdf-common";
import { threeplApi, ThreeplApiError, type DeliveryItem, type DeliveryJob } from "./api";

export type Tone = "success" | "warning" | "error" | "neutral" | "accent";
export type BadgeSpec = { label: string; tone: Tone };
export type View = "open" | "pending" | "overdue" | "done" | "all";

const TONE: Record<Tone, string> = {
  success: "bg-synced/15 text-synced",
  warning: "bg-warning-bg text-warning-text",
  error: "bg-err-bg text-err",
  neutral: "bg-bg text-ink-secondary border border-border",
  accent: "bg-accent-soft text-accent-ink",
};

/** A day in the ERP's own date format; empty for nothing. */
export function fmtDay(iso: string | null | undefined): string {
  return iso ? formatDate(iso) : "";
}

export const money = (sen: number | null): string =>
  sen == null ? "" : `RM ${(sen / 100).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function todayMyt(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function Badge({ b }: { b: BadgeSpec }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${TONE[b.tone]}`}>{b.label}</span>;
}

const dayOf = (j: DeliveryJob) => j.plannedDate ?? j.customerDate;
const units = (j: DeliveryJob) => j.items.reduce((a, i) => a + i.qty, 0);
export const goodsOf = (j: DeliveryJob) => j.items.map((i) => `${i.qty} x ${i.description || i.code}${i.variant ? ` (${i.variant})` : ""}`).join(", ");

/** Where the job stands in Last Mile, in the driver's own steps. */
export function lastMileBadge(j: DeliveryJob): BadgeSpec {
  if (j.done) return { label: "Delivered", tone: "success" };
  if (j.arrivedAt) return { label: "Arrived", tone: "warning" };
  if (j.departedAt) return { label: "On the way", tone: "warning" };
  if (j.status === "LOADED") return { label: "Loaded", tone: "accent" };
  return { label: "Planned", tone: "neutral" };
}

/** Whether the goods are in, and when the rest is due: what tells the 3PL a job can go out. */
export function stockBadge(j: DeliveryJob): BadgeSpec {
  if (!j.items.length) return { label: "No goods listed", tone: "neutral" };
  const waiting = j.items.filter((i) => i.stock !== "READY");
  if (!waiting.length) return { label: "Ready to deliver", tone: "success" };
  const etas = waiting.map((i) => i.poEta).filter((d): d is string => !!d).sort();
  if (etas.length === waiting.length) return { label: `Goods due ${fmtDay(etas[etas.length - 1])}`, tone: "warning" };
  return { label: "Not in stock yet", tone: "error" };
}

/** The incoming Purchase Orders of the lines not yet in stock, each with its ETA. */
export function incomingOf(j: DeliveryJob): string {
  const seen = new Map<string, string | null>();
  for (const i of j.items) {
    if (i.stock === "READY") continue;
    for (const x of i.incoming) if (!seen.has(x.po) || (x.eta && !seen.get(x.po))) seen.set(x.po, x.eta);
  }
  return [...seen].map(([po, eta]) => (eta ? `${po} ETA ${fmtDay(eta)}` : po)).join(", ");
}

/** The tabs follow Delivery Planning's states; a delivered job is Delivered whatever its stock says. */
export function inTab(j: DeliveryJob, view: View): boolean {
  if (view === "all") return true;
  if (view === "done") return j.done;
  if (j.done) return false;
  if (view === "open") return j.dpState === "PENDING_SCHEDULE";
  if (view === "pending") return j.dpState === "PENDING_DELIVERY";
  return j.dpState === "OVERDUE";
}

const STOCK_ITEM: Record<DeliveryItem["stock"], BadgeSpec> = {
  READY: { label: "In stock", tone: "success" },
  PARTIAL: { label: "Part in stock", tone: "warning" },
  PENDING: { label: "Not in stock", tone: "error" },
};

const matches = (j: DeliveryJob, q: string) =>
  !q || `${j.doNo} ${j.soDocNo ?? ""} ${j.customer} ${j.address} ${j.lorry ?? ""} ${j.driver ?? ""}`.toLowerCase().includes(q.toLowerCase());

function DateCell({ job, onSave }: { job: DeliveryJob; onSave: (date: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const day = dayOf(job);
  if (job.done) return <span className="font-semibold">{fmtDay(day) || "Not set"}</span>;
  return (
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="w-[150px]">
      <DateField
        value={day ?? ""} min={todayMyt()} disabled={busy} aria-label={`Delivery date for ${job.doNo}`}
        onChange={(v) => {
          if (!v || v === day) return;
          setBusy(true);
          void onSave(v).finally(() => setBusy(false));
        }}
      />
    </div>
  );
}

function DownloadDo({ doNo, onDownload }: { doNo: string; onDownload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button" disabled={busy} aria-label={`${busy ? "Preparing" : "Download"} ${doNo}`}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        setBusy(true);
        void onDownload().finally(() => setBusy(false));
      }}
      className="ml-2 h-11 rounded-md border border-border bg-surface px-2.5 text-[12px] font-semibold text-primary hover:bg-bg disabled:opacity-60 md:h-8"
    >
      {busy ? "Preparing" : "Download"}
    </button>
  );
}

function Facts({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-ink-muted">{k}</dt>
          <dd className="m-0 min-w-0 break-words text-ink">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function Expansion({ job, onDownload }: { job: DeliveryJob; onDownload: () => Promise<void> }) {
  const cats = [...new Set(job.items.map((i) => i.category || "Other"))];
  return (
    <div className="grid gap-5 p-4 md:grid-cols-2">
      <div className="min-w-0">
        <div className="mb-2 flex items-center text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">Delivery <DownloadDo doNo={job.doNo} onDownload={onDownload} /></div>
        <Facts rows={[
          ["Customer", job.customer],
          ["Address", job.address || "Not given"],
          ["Phone", job.phone ?? "Not given"],
          ["Customer's date", fmtDay(job.customerDate) || "Not given"],
          ["Planned date", fmtDay(job.plannedDate) || "Not set"],
          ["Sales Exemption Expiry", fmtDay(job.exemptionDate) || "Not given"],
          ["Balance", money(job.balanceSen) || "Not given"],
          ["Sales Order", job.soDocNo ?? ""],
          ["Delivery Order", `${job.doNo}${job.doDate ? ` (${fmtDay(job.doDate)})` : ""}`],
          ["Lorry", job.lorry ?? "Not given"],
          ["Driver", job.driver ?? "Not given"],
          ["Helpers", job.helpers.join(", ") || "None"],
        ]} />
      </div>
      <div className="min-w-0">
        <div className="mb-2 flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">Last Mile <Badge b={lastMileBadge(job)} /></div>
        <Facts rows={[
          ["Left", job.departedAt ?? "Not yet"],
          ["Arrived", job.arrivedAt ?? "Not yet"],
          ["Delivered", job.deliveredAt ?? "Not yet"],
          ["Proof of delivery", job.proof ? "Received" : "Not yet"],
        ]} />
        <div className="mb-2 mt-5 flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted">Goods <Badge b={stockBadge(job)} /></div>
        {job.items.length === 0 ? <div className="text-[12.5px] text-ink-muted">No goods listed.</div> : cats.map((cat) => (
          <div key={cat} className="mb-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-secondary">{cat}</div>
            <table className="w-full text-[12.5px]">
              <tbody>
                {job.items.filter((i) => (i.category || "Other") === cat).map((i, n) => (
                  <tr key={`${i.code}-${n}`} className="border-b border-border-subtle last:border-0">
                    <td className="py-1.5 pr-3 align-top">
                      <div className="font-semibold">{i.description || i.code}</div>
                      {i.variant && <div className="text-[12px] text-ink-secondary">{i.variant}</div>}
                      {i.description2 && i.description2 !== i.variant && <div className="text-[12px] text-ink-secondary">{i.description2}</div>}
                      {i.stock !== "READY" && (
                        <div className="mt-0.5 text-[12px] text-ink-muted">
                          {i.incoming.length
                            ? i.incoming.map((x) => (x.eta ? `${x.po} ETA ${fmtDay(x.eta)}` : `${x.po} (no ETA yet)`)).join(", ")
                            : "No Purchase Order yet"}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-3 text-right align-top">{i.qty} {i.uom ?? ""}</td>
                    <td className="whitespace-nowrap py-1.5 text-right align-top"><Badge b={STOCK_ITEM[i.stock]} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}

const TH = "sticky top-0 z-[1] h-10 whitespace-nowrap border-b border-border bg-bg px-3 text-left text-[11.5px] font-semibold uppercase tracking-wide text-ink-muted";
const TD = "h-[52px] border-b border-border-subtle px-3 align-middle text-[12.5px]";

export function DeliveriesPage({ onExpired }: { onExpired: () => void }) {
  const [rows, setRows] = useState<DeliveryJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("open");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const [viewWidth, setViewWidth] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [rows]);

  const load = useCallback(() => {
    setError(null);
    threeplApi.deliveries().then(
      (r) => setRows(r.rows),
      (e: unknown) => {
        if (e instanceof ThreeplApiError && e.status === 401) onExpired();
        else setError(e instanceof Error ? e.message : "The deliveries could not be loaded.");
      },
    );
  }, [onExpired]);
  useEffect(() => { load(); }, [load]);

  const all = rows ?? [];
  const shown = useMemo(() => all.filter((j) => inTab(j, view) && matches(j, q.trim())), [all, view, q]);
  const n = (v: View) => all.filter((j) => inTab(j, v)).length;

  const saveDate = async (job: DeliveryJob, date: string) => {
    try {
      await threeplApi.setDate(job.key, date);
      setRows((cur) => (cur ?? []).map((x) => (x.key === job.key ? { ...x, plannedDate: date } : x)));
      setToast({ text: `${job.doNo}: delivery date set to ${fmtDay(date)}`, bad: false });
    } catch (e) {
      if (e instanceof ThreeplApiError && e.status === 401) { onExpired(); return; }
      setToast({ text: e instanceof Error ? e.message : "That did not work. Try again.", bad: true });
    }
  };

  const downloadDo = async (job: DeliveryJob) => {
    setToast(null);
    try {
      deliverPdfBlob(await threeplApi.doPdf(job.key), `${job.doNo}.pdf`);
    } catch (e) {
      if (e instanceof ThreeplApiError && e.status === 401) { onExpired(); return; }
      setToast({ text: `${job.doNo}: ${e instanceof Error ? e.message : "The Delivery Order could not be downloaded."}`, bad: true });
    }
  };

  const tabs: Array<{ key: View; label: string }> = [
    { key: "open", label: "To deliver" },
    { key: "pending", label: "Pending delivery" },
    { key: "overdue", label: "Overdue" },
    { key: "done", label: "Delivered" },
    { key: "all", label: "All" },
  ];
  const COLS = ["Delivery date", "Sales Exemption Expiry", "Stock", "Incoming PO", "Document", "Customer", "Goods", "Qty", "Balance", "Address", "Phone", "Lorry", "Driver", "Last Mile"];

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <button
            key={t.key} type="button" onClick={() => { setView(t.key); setOpen(null); }}
            className={`h-8 rounded-full px-3 text-[12.5px] font-semibold ${view === t.key ? "bg-primary text-white" : "border border-border bg-surface text-ink-secondary hover:bg-bg"}`}
          >
            {t.label} <span className="opacity-70">{n(t.key)}</span>
          </button>
        ))}
        <input
          value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search document, customer, address, lorry or driver"
          className="ml-auto h-9 w-full rounded-md border border-border bg-surface px-3 text-[12.5px] outline-none focus:border-primary sm:w-[340px]"
        />
      </div>
      {toast && (
        <div role="status" className={`flex items-center justify-between rounded-md px-3 py-2 text-[12.5px] ${toast.bad ? "bg-err-bg text-err" : "bg-synced/10 text-ink"}`}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="text-[12px] font-semibold underline">Close</button>
        </div>
      )}
      {error && !rows ? (
        <div className="rounded-md border border-border bg-surface p-4 text-[13px]">
          {error} <button type="button" onClick={load} className="ml-2 font-semibold text-primary underline">Try again</button>
        </div>
      ) : !rows ? (
        <div className="p-4 text-[13px] text-ink-muted">Loading deliveries</div>
      ) : (
        <div ref={scroller} className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-surface">
          <table className="w-full min-w-[1500px] border-separate border-spacing-0">
            <thead><tr>{COLS.map((c) => <th key={c} className={TH}>{c}</th>)}</tr></thead>
            <tbody>
              {shown.length === 0 ? (
                <tr><td colSpan={COLS.length} className="p-6 text-center text-[13px] text-ink-muted">
                  {q.trim() ? `No delivery matches "${q.trim()}".` : view === "done" ? "No delivered jobs yet." : view === "overdue" ? "Nothing overdue." : "No deliveries on your lorries right now."}
                </td></tr>
              ) : shown.map((j) => (
                <Fragment key={j.key}>
                  <tr onClick={() => setOpen((cur) => (cur === j.key ? null : j.key))} className={`cursor-pointer hover:bg-primary-soft ${open === j.key ? "bg-primary-soft" : ""}`}>
                    <td className={TD}><DateCell job={j} onSave={(d) => saveDate(j, d)} /></td>
                    <td className={`${TD} whitespace-nowrap font-semibold`}>{fmtDay(j.exemptionDate)}</td>
                    <td className={TD}><Badge b={stockBadge(j)} /></td>
                    <td className={`${TD} max-w-[220px] truncate text-ink-secondary`} title={incomingOf(j)}>{incomingOf(j)}</td>
                    <td className={`${TD} whitespace-nowrap font-semibold`}>{j.doNo}<DownloadDo doNo={j.doNo} onDownload={() => downloadDo(j)} /></td>
                    <td className={`${TD} max-w-[180px] truncate`}>{j.customer}</td>
                    <td className={`${TD} max-w-[300px] truncate`} title={goodsOf(j)}>{goodsOf(j)}</td>
                    <td className={`${TD} text-right`}>{units(j)}</td>
                    <td className={`${TD} whitespace-nowrap text-right ${(j.balanceSen ?? 0) > 0 ? "font-semibold" : ""}`}>{money(j.balanceSen)}</td>
                    <td className={`${TD} max-w-[260px] truncate text-ink-secondary`} title={j.address}>{j.address}</td>
                    <td className={`${TD} whitespace-nowrap`}>{j.phone ?? ""}</td>
                    <td className={`${TD} whitespace-nowrap`}>{j.lorry ?? ""}</td>
                    <td className={`${TD} whitespace-nowrap`}>{j.driver ?? ""}</td>
                    <td className={TD}><Badge b={lastMileBadge(j)} /></td>
                  </tr>
                  {open === j.key && <tr><td colSpan={COLS.length} className="border-b border-border bg-bg/40 p-0"><div className="sticky left-0" style={viewWidth ? { width: viewWidth } : undefined}><Expansion job={j} onDownload={() => downloadDo(j)} /></div></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows && <div className="text-[12px] text-ink-muted">{shown.length} {shown.length === 1 ? "delivery" : "deliveries"}</div>}
    </div>
  );
}
