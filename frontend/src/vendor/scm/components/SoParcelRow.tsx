import { useState } from "react";
import { ChevronDown, Copy, ExternalLink, Package } from "lucide-react";
import { serviceNotify } from "../lib/dialog-service";
import { PARCEL_STEPS, SPX_SITE, expectedDays, parcelLine, parcelRowLine, parcelStep, stepTime, type SoParcel } from "../lib/so-parcels";
import type { CourierStatus } from "../lib/courier-parcels";
import { TrackProgress } from "./TrackProgress";

const TEAL = "rgb(22,105,95)";
const AMBER = ["rgb(246,236,220)", "rgb(161,106,46)"] as const;
const GREEN = ["rgb(220,237,233)", TEAL] as const;
const GREY = ["rgb(227,230,224)", "rgb(118,123,110)"] as const;
const RED = ["rgb(250,228,224)", "rgb(184,51,31)"] as const;
const COLORS: Record<CourierStatus, readonly [string, string]> = {
  BOOKED: GREY, PACKED: GREY, IN_TRANSIT: AMBER, DELIVERING: GREEN, DELIVERED: GREEN, PROBLEM: RED, CANCELLED: GREY,
};

export function ParcelChip({ p }: { p: SoParcel }) {
  const [background, color] = COLORS[p.status];
  return <span className="inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em]" style={{ background, color }}>{p.statusLabel}</span>;
}

function TrackingNumber({ no }: { no: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(no);
      setCopied(true);
    } catch {
      void serviceNotify({ title: "The number was not copied", body: "Press and hold the tracking number to copy it.", tone: "error" });
    }
  };
  return (
    <>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] text-ink-muted">SPX tracking number</div>
          <div className="break-all text-[14px] font-bold text-ink">{no}</div>
        </div>
        <button type="button" onClick={() => void copy()} className="flex min-h-[40px] flex-none cursor-pointer items-center gap-1.5 rounded-md border border-border bg-white px-3 text-[12.5px] font-semibold text-ink"><Copy size={14} />{copied ? "Copied" : "Copy"}</button>
      </div>
      <a href={SPX_SITE} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center justify-center gap-2 rounded-lg border bg-white text-[13px] font-semibold" style={{ borderColor: TEAL, color: TEAL }}><ExternalLink size={15} />Open SPX tracking</a>
    </>
  );
}

function Detail({ p }: { p: SoParcel }) {
  const days = expectedDays(p);
  const at = parcelStep(p);
  const steps = [...p.steps].reverse();
  return (
    <div className="flex flex-col gap-3 pb-4">
      <div className="text-[13px]" style={{ color: p.status === "PROBLEM" ? RED[1] : "rgb(65,69,57)" }}>{parcelLine(p)}</div>
      {days ? <div><div className="text-[11px] text-ink-muted">Expected delivery</div><div className="text-[24px] font-bold leading-tight" style={{ color: TEAL }}>{days}</div></div> : null}
      {at === null ? null : <TrackProgress steps={PARCEL_STEPS} at={at} />}
      {p.fromCourier ? null : <div className="text-[12px] text-ink-muted">The steps from SPX are not available right now. This section tries again by itself.</div>}
      {steps.length > 0 ? (
        <ol className="flex flex-col gap-2" aria-label="SPX steps">
          {steps.map((s, i) => (
            <li key={`${s.at}|${s.status}|${steps.length - i}`} className={`flex items-center gap-3 text-[12px] ${i === 0 ? "font-semibold text-ink" : "text-ink-muted"}`}>
              <time dateTime={s.at} className="w-[84px] flex-none">{stepTime(s.at)}</time>
              <span className="h-2 w-2 flex-none rounded-full" style={{ background: i === 0 ? TEAL : "rgb(190,194,185)" }} />
              <span>{s.statusLabel}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {p.items.length > 0 ? (
        <div className="rounded-lg px-3 py-2.5 text-[13px] leading-relaxed text-ink" style={{ background: "rgb(246,247,244)" }}>
          <div className="text-[11px] text-ink-muted">In this parcel</div>
          {p.items.map((it, i) => (
            <div key={i}>{it.name} x {it.qty}{it.otherSo ? <span className="ml-2 inline-block rounded-full px-2 text-[11px] font-semibold" style={{ background: AMBER[0], color: AMBER[1] }}>For {it.otherSo}</span> : null}</div>
          ))}
        </div>
      ) : null}
      {p.trackingNo ? <TrackingNumber no={p.trackingNo} /> : null}
    </div>
  );
}

/** One SPX parcel in the "Delivery tracking" card, beside the lorry DOs. */
export function SoParcelRow({ p, first, expanded, onToggle }: { p: SoParcel; first: boolean; expanded: boolean; onToggle: () => void }) {
  const days = expectedDays(p);
  return (
    <div className={first ? "" : "border-t border-border-subtle"}>
      <button type="button" aria-expanded={expanded} onClick={onToggle} className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 py-3.5 text-left">
        <Package size={18} className="flex-none text-ink-muted" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[14px] font-semibold" style={{ color: TEAL }}>{p.doNumber}</span>
            <ParcelChip p={p} />
          </div>
          <div className="mt-1 truncate text-[12px] text-ink-muted">{parcelRowLine(p)}</div>
        </div>
        {days ? <div className="flex-none text-right"><div className="text-[14px] font-bold leading-tight" style={{ color: TEAL }}>{days}</div><div className="text-[11px] text-ink-muted">expected</div></div> : null}
        <ChevronDown size={16} className="flex-none text-ink-muted" style={{ transform: expanded ? "rotate(180deg)" : undefined, transition: "transform 150ms" }} />
      </button>
      {expanded ? <Detail p={p} /> : null}
    </div>
  );
}

/** Under the lorry map: the parcels, which no map can show. */
export function ParcelsNotOnMap({ parcels }: { parcels: readonly SoParcel[] }) {
  if (parcels.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-border-subtle pt-2.5">
      <div className="text-[11px] text-ink-muted">Not on the map</div>
      {parcels.map((p) => {
        const days = expectedDays(p);
        return (
          <div key={p.doId}>
            <div className="flex items-center gap-2 text-[12px] font-semibold text-ink"><Package size={16} className="flex-none text-ink-muted" /><span className="min-w-0 flex-1 truncate">{p.doNumber} · SPX parcel</span><ParcelChip p={p} /></div>
            {days ? <div className="mt-1 text-[12px] text-ink-secondary">Expected {days}</div> : null}
          </div>
        );
      })}
    </div>
  );
}
