import { useState, type ReactNode } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Truck } from "lucide-react";
import { cn } from "../../lib/utils";
import { PortalFrame } from "../components/PortalFrame";
import { StatusPill } from "../components/StatusPill";
import {
  dayText, headline, linkIsGone, LORRY_PILL, lorrySteps, momentDayText, PARCEL_PILL, parcelSteps, rangeText, refetchEvery,
  type OrderTrack, type StepRow, type TrackedItem, type TrackedLorry, type TrackedParcel,
} from "../orderTrack";
import { portalApi } from "../portalApi";
import type { PortalStatusColor } from "../types";

const CARD = "rounded-xl border border-border bg-surface p-4";
const BUTTON = "rounded-md border border-border bg-surface px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

function Card({ label, pill, items, children }: { label: string; pill: { label: string; color: PortalStatusColor }; items: Array<TrackedItem & { otherSo?: string | null }>; children: ReactNode }) {
  return (
    <section className={CARD} aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">{label}</h2>
        <StatusPill {...pill} />
      </div>
      <ul className="mb-3 mt-2 space-y-1 text-sm text-ink">
        {items.map((item, i) => (
          <li key={i} className="flex justify-between gap-3">
            <span className="min-w-0 break-words font-semibold">
              {item.name}
              {item.otherSo && <span className="block text-[11px] font-normal text-ink-muted">From your order {item.otherSo}</span>}
            </span>
            <span className="shrink-0 text-ink-secondary">x{item.qty}</span>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}

function Steps({ rows }: { rows: StepRow[] }) {
  return (
    <ol>
      {rows.map((row, i) => (
        <li key={row.label} className="relative pb-3 pl-6 last:pb-0" aria-current={row.state === "now" ? "step" : undefined}>
          {i < rows.length - 1 && <span aria-hidden className={cn("absolute bottom-0 left-[5px] top-2 w-0.5", row.state === "past" ? "bg-primary" : "bg-border")} />}
          <span aria-hidden className={cn("absolute left-0 top-1 h-3 w-3 rounded-full", row.state === "next" ? "bg-border" : "bg-primary", row.state === "now" && "ring-4 ring-primary/15")} />
          <span className={cn("block text-[13px]", row.state === "next" ? "text-ink-muted" : "text-ink", row.state === "now" && "font-semibold")}>{row.label}</span>
          {row.when && <span className="block text-[12px] text-ink-muted">{row.when}</span>}
        </li>
      ))}
    </ol>
  );
}

const Delivered = ({ on }: { on: string | null }) => <div className="text-[13px] text-ink-secondary">{on ? `Delivered on ${on}` : "Delivered"}</div>;

function LorryCard({ lorry, label }: { lorry: TrackedLorry; label: string }) {
  return (
    <Card label={label} pill={LORRY_PILL[lorry.step]} items={lorry.items}>
      {lorry.step === "delivered" ? <Delivered on={lorry.date && dayText(lorry.date)} /> : <Steps rows={lorrySteps(lorry)} />}
    </Card>
  );
}

function CopyButton({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setLabel("Copied");
    } catch {
      setLabel("Not copied");
    }
  };
  return <button type="button" className={cn(BUTTON, "shrink-0")} aria-live="polite" onClick={() => void copy()}>{label}</button>;
}

function ParcelState({ parcel }: { parcel: TrackedParcel }) {
  const { stage } = parcel;
  if (stage === "delayed") {
    return <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-[13px] text-amber-700">Delivery delayed. Our staff will contact you.</div>;
  }
  if (stage === "delivered") return <Delivered on={parcel.at && momentDayText(parcel.at)} />;
  return (
    <>
      {parcel.expectedDelivery && <div className="mb-3 text-[13px] text-ink-secondary">Expected {rangeText(parcel.expectedDelivery)}</div>}
      <Steps rows={parcelSteps({ ...parcel, stage })} />
    </>
  );
}

function ParcelCard({ parcel, label }: { parcel: TrackedParcel; label: string }) {
  const open = parcel.stage !== "delayed";
  return (
    <Card label={label} pill={PARCEL_PILL[parcel.stage]} items={parcel.items}>
      <ParcelState parcel={parcel} />
      {parcel.trackingNo && (
        <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
          <div className="min-w-0 text-[11px] text-ink-muted">
            {parcel.courier ? `${parcel.courier} tracking no.` : "Tracking no."}
            <span className="block break-all font-mono text-[13px] text-ink-secondary">{parcel.trackingNo}</span>
          </div>
          {open && <CopyButton text={parcel.trackingNo} />}
        </div>
      )}
      {open && parcel.trackingUrl && (
        <a href={parcel.trackingUrl} target="_blank" rel="noopener noreferrer" className={cn(BUTTON, "mt-3 flex w-full items-center justify-center gap-1.5")}>
          Track on {parcel.courier ?? "the courier's page"} <ExternalLink size={12} aria-hidden />
        </a>
      )}
    </Card>
  );
}

const numbered = (label: string, i: number, total: number): string => (total > 1 ? `${label} ${i + 1} of ${total}` : label);

function Order({ track }: { track: OrderTrack }) {
  const head = headline(track);
  const Icon = track.allDelivered ? CheckCircle2 : Truck;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4">
      <div className="text-[12px] uppercase tracking-wide text-ink-muted">Order {track.soNumber}</div>
      <div className={cn("flex items-start gap-3", CARD)}>
        <Icon className="mt-0.5 h-6 w-6 shrink-0 text-primary" aria-hidden />
        <div>
          <h1 className="text-lg font-semibold text-ink">{head.title}</h1>
          <div className="mt-1 text-sm text-ink-secondary">{head.detail}</div>
        </div>
      </div>
      {track.lorries.map((lorry, i) => <LorryCard key={`lorry-${i}`} lorry={lorry} label={numbered("Houzs Century lorry", i, track.lorries.length)} />)}
      {track.parcels.map((parcel, i) => (
        <ParcelCard key={parcel.trackingNo ?? `parcel-${i}`} parcel={parcel} label={numbered(parcel.courier ? `${parcel.courier} parcel` : "Parcel", i, track.parcels.length)} />
      ))}
      {track.waiting.length > 0 && (
        <Card label="Still to come" pill={{ label: "Being arranged", color: "grey" }} items={track.waiting}>
          <div className="text-[13px] text-ink-secondary">We will message you when the delivery date is set.</div>
        </Card>
      )}
      {!track.allDelivered && <div className="text-[12px] text-ink-muted">This page updates by itself. Questions? Reply to us in WhatsApp.</div>}
    </div>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-8 text-center">
      <h1 className="mb-2 text-lg font-semibold">{title}</h1>
      <div className="text-sm text-ink-secondary">{children}</div>
    </div>
  );
}

/** The customer's page of one SO: its lorry deliveries and its parcels, without a login (design v3, owner 2026-12-30). */
export function PortalOrderTrackPage() {
  const { code = "" } = useParams();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["portal", "order-track", code],
    queryFn: () => portalApi.get<OrderTrack>(`/api/public/track-order/${encodeURIComponent(code)}`, ""),
    refetchInterval: (query) => refetchEvery(query.state.data, query.state.error),
    refetchOnWindowFocus: true,
  });
  const body = () => {
    if (linkIsGone(error)) return <Message title="Link not valid">This tracking link is not valid. Please use the latest link we sent you in WhatsApp, or reply to us there.</Message>;
    if (data) return <Order track={data} />;
    if (!error) return <div role="status" className="py-10 text-center text-ink-muted">Loading your order…</div>;
    return (
      <Message title="Could not load your order">
        {error.message}
        <button type="button" className={cn(BUTTON, "mx-auto mt-4 block")} disabled={isFetching} onClick={() => void refetch()}>{isFetching ? "Loading…" : "Try again"}</button>
      </Message>
    );
  };
  return <PortalFrame kind="delivery">{body()}</PortalFrame>;
}
