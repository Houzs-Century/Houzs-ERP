import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { APIProvider, Map, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { ChevronDown, Map as MapIcon, RefreshCw, X } from "lucide-react";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { LORRY_ICON_PX, LORRY_OFF_COLOR, lorryTopIconUrl } from "../lib/lorry-icon";
import { fmtTime, todayMY } from "../../../../../shared/src/vendor/shared/format";
import {
  DIRECTIONS_POLL_MS, STALE_AFTER_MIN, aboutDuration, arrivalMinutes, closedLine, minutesSince,
  progressStep, stopsBefore, useSoLiveLorries, type LiveDo, type MapPoint, type TrackedDo,
} from "../lib/so-live-lorries";

const MAPS_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? "";
const TEAL = "rgb(22,105,95)";
const AMBER = "rgb(161,106,46)";
const BLUE = "#2563eb";
const DRIVEN = "#9aa0a6";
const MAX_FIT_ZOOM = 16;

type Road = { legSeconds: number[]; meters: number; path: MapPoint[]; at: number };

const CHIP: Record<string, [string, string, string]> = {
  on: ["ON THE WAY", "rgb(220,237,233)", TEAL],
  road: ["LORRY ON THE ROAD", "rgb(246,236,220)", AMBER],
  sched: ["SCHEDULED", "rgb(227,230,224)", "rgb(118,123,110)"],
  arr: ["ARRIVED", "rgb(246,236,220)", AMBER],
  done: ["DELIVERED", "rgb(220,237,233)", TEAL],
};

function chipOf(d: TrackedDo): string {
  if (d.state === "delivered") return "done";
  if (d.state === "arrived") return "arr";
  if (d.state === "live") return d.live?.headingHere ? "on" : "road";
  return "sched";
}

function Chip({ k }: { k: string }) {
  const [text, bg, fg] = CHIP[k];
  return <span className="inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[9.5px] font-bold tracking-[0.06em]" style={{ background: bg, color: fg }}>{text}</span>;
}

function crewLine(d: TrackedDo): string {
  if (!d.lorry) return "";
  const parts = [d.lorry.plate ? `Lorry ${d.lorry.plate}` : null, d.lorry.driver ? `Driver ${d.lorry.driver}` : null];
  if (d.state === "live" && d.live?.headingHere && d.departedAt) parts.push(`left ${fmtTime(d.departedAt)}`);
  else if (d.state === "live" && d.lorry.startedAt) parts.push(`started driving ${fmtTime(d.lorry.startedAt)}`);
  return parts.filter(Boolean).join(" · ");
}

function DoHead({ d }: { d: TrackedDo }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[14px] font-semibold underline" style={{ color: TEAL }}>{d.doNumber ?? "DO"}</span>
      <Chip k={chipOf(d)} />
    </div>
  );
}

const STEPS = ["Scheduled", "On the way", "Arrived", "Delivered"];
function Progress({ at }: { at: number }) {
  return (
    <div className="relative">
      <div className="absolute left-[12.5%] right-[12.5%] top-[6px] h-[2px] bg-border" />
      <div className="absolute left-[12.5%] top-[6px] h-[2px]" style={{ width: `${(at / 3) * 75}%`, background: TEAL }} />
      <div className="relative flex">
        {STEPS.map((s, i) => (
          <div key={s} className="flex w-1/4 flex-col items-center">
            <div className="h-3 w-3 rounded-full border-2" style={{ background: i <= at ? TEAL : "#fff", borderColor: i <= at ? TEAL : "rgb(208,212,204)" }} />
            <div className={`mt-1 text-[11px] ${i === at ? "font-semibold text-ink" : "text-ink-muted"}`}>{s}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function useRoad(d: TrackedDo, live: LiveDo, stale: boolean) {
  const routes = useMapsLibrary("routes");
  const pos = live.position;
  const dest = live.customer;
  const via = live.earlier.map((e) => e.point).filter((p): p is MapPoint => !!p);
  return useQuery<Road>({
    queryKey: ["so-live-lorries", "road", d.doId],
    enabled: !!routes && !!pos && !!dest && !stale,
    refetchInterval: DIRECTIONS_POLL_MS,
    staleTime: DIRECTIONS_POLL_MS,
    gcTime: 0,
    retry: 1,
    queryFn: async () => {
      const { routes: found } = await routes!.Route.computeRoutes({
        origin: { lat: pos!.lat, lng: pos!.lng },
        destination: dest!,
        intermediates: via.map((p) => ({ location: p })),
        travelMode: "DRIVING",
        routingPreference: "TRAFFIC_UNAWARE",
        region: "my",
        fields: ["legs", "distanceMeters", "path"],
      });
      const route = found?.[0];
      const legs = route?.legs ?? [];
      return {
        legSeconds: legs.map((l) => Math.round((l.durationMillis ?? 0) / 1000)),
        meters: route?.distanceMeters ?? 0,
        path: (route?.path ?? []).map((p) => ({ lat: p.lat, lng: p.lng })),
        at: Date.now(),
      };
    },
  });
}

function circle(fill: string, scale: number): google.maps.Symbol {
  return { path: google.maps.SymbolPath.CIRCLE, scale, fillColor: fill, fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 2 };
}

function Overlay({ live, stale, route }: { live: LiveDo; stale: boolean; route: MapPoint[] }) {
  const map = useMap();
  const fitted = useRef<"none" | "lorry" | "route">("none");
  useEffect(() => {
    if (!map || typeof google === "undefined") return;
    const objs: Array<{ setMap: (m: google.maps.Map | null) => void }> = [];
    const bounds = new google.maps.LatLngBounds();
    if (live.driven.length >= 2) {
      objs.push(new google.maps.Polyline({ path: live.driven, map, strokeColor: DRIVEN, strokeOpacity: 0.9, strokeWeight: 4, zIndex: 1 }));
    }
    if (route.length >= 2) {
      objs.push(new google.maps.Polyline({ path: route, map, strokeColor: BLUE, strokeOpacity: 0.85, strokeWeight: 4, zIndex: 2 }));
      for (const p of route) bounds.extend(p);
    }
    live.earlier.forEach((e, i) => {
      if (!e.point) return;
      bounds.extend(e.point);
      objs.push(new google.maps.Marker({ position: e.point, map, zIndex: 900, title: "Stop before yours", icon: circle(DRIVEN, 10), label: { text: String(i + 1), color: "#ffffff", fontWeight: "bold", fontSize: "11px" } }));
    });
    if (live.customer) {
      bounds.extend(live.customer);
      objs.push(new google.maps.Marker({ position: live.customer, map, zIndex: 1000, title: "Customer", icon: circle(TEAL, 11) }));
    }
    if (live.position) {
      const p = { lat: live.position.lat, lng: live.position.lng };
      bounds.extend(p);
      objs.push(new google.maps.Marker({
        position: p, map, zIndex: 2000, title: "Lorry",
        icon: {
          url: lorryTopIconUrl(stale ? LORRY_OFF_COLOR : "#1f2937", live.position.heading, stale || live.position.ignition === false ? "off" : "live"),
          scaledSize: new google.maps.Size(LORRY_ICON_PX, LORRY_ICON_PX),
          anchor: new google.maps.Point(LORRY_ICON_PX / 2, LORRY_ICON_PX / 2),
        },
      }));
    }
    const want = route.length >= 2 ? "route" : "lorry";
    if (fitted.current !== "route" && fitted.current !== want && !bounds.isEmpty()) {
      map.fitBounds(bounds, 48);
      google.maps.event.addListenerOnce(map, "idle", () => { if ((map.getZoom() ?? 0) > MAX_FIT_ZOOM) map.setZoom(MAX_FIT_ZOOM); });
      fitted.current = want;
    }
    return () => { for (const o of objs) o.setMap(null); };
  }, [map, live, stale, route]);
  return null;
}

function Legend({ earlier }: { earlier: boolean }) {
  const item = (swatch: ReactNode, text: string) => <span className="flex items-center gap-1.5">{swatch}{text}</span>;
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-muted">
      {item(<span className="inline-block h-[3px] w-4 rounded" style={{ background: DRIVEN }} />, "Driven today")}
      {item(<span className="inline-block h-[3px] w-4 rounded" style={{ background: BLUE }} />, "Planned route")}
      {earlier ? item(<span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: DRIVEN }} />, "Stop before yours") : null}
    </div>
  );
}

function Status({ live, stale, road, nowMs, short }: { live: LiveDo; stale: boolean; road: ReturnType<typeof useRoad>; nowMs: number; short: boolean }) {
  const label = <div className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.18em] text-ink-muted">Estimated arrival</div>;
  const big = (t: string, muted = false) => <div className="mt-0.5 text-[24px] font-bold" style={{ color: muted ? "rgb(65,69,57)" : TEAL }}>{t}</div>;
  const posAge = live.position ? minutesSince(live.position.recordedAt, nowMs) : 0;
  if (stale) {
    return (
      <div>
        {label}{big("Arriving soon.", true)}
        <div className="text-[13px] font-semibold text-ink-secondary">Location from {posAge} min ago.</div>
        <div className="mt-2 text-[12px] text-ink-muted">The lorry has not sent a new position. No arrival time until it does.</div>
      </div>
    );
  }
  const n = live.earlier.length;
  const body = n === 0
    ? "The lorry is driving to this customer now."
    : `The lorry is delivering to ${n === 1 ? "another customer" : "other customers"} first. The time includes the drive there and unloading.`;
  if (!live.customer) {
    return <div>{label}{big("Arriving soon.", true)}<div className="text-[13px] text-ink-secondary">The customer address could not be placed on the map, so there is no arrival time.</div></div>;
  }
  if (!road.data) {
    return <div>{label}{big(road.isError ? "Arriving soon." : "Working out…", true)}<div className="text-[13px] text-ink-secondary">{road.isError ? "The road route is not available right now. This section tries again by itself." : body}</div></div>;
  }
  const mins = arrivalMinutes(road.data.legSeconds, live.earlier.map((e) => e.unloadMin));
  const sub = n === 0 ? `${(road.data.meters / 1000).toFixed(1)} km by road` : stopsBefore(n);
  return (
    <div>
      {label}{big(aboutDuration(mins))}
      <div className="text-[13px] font-semibold text-ink-secondary">Around {fmtTime(road.data.at + mins * 60_000)} · {sub}</div>
      {short ? null : <div className="text-[13px] text-ink-secondary">{body}</div>}
      <div className="mt-2 text-[12px] text-ink-muted">
        Road route in normal traffic, updated {minutesSince(new Date(road.data.at).toISOString(), nowMs)} min ago. Lorry position {posAge} min ago.
      </div>
    </div>
  );
}

function LiveBody({ d, live, nowMs }: { d: TrackedDo; live: LiveDo; nowMs: number }) {
  const [failed, setFailed] = useState(false);
  const stale = !!live.position && minutesSince(live.position.recordedAt, nowMs) > STALE_AFTER_MIN;
  if (!live.position) {
    return (
      <div className="rounded-md border px-3 py-2.5 text-[13px] text-ink-secondary" style={{ background: "rgb(246,241,233)", borderColor: "rgb(229,214,190)" }}>
        <b className="font-semibold text-ink">Arriving soon.</b> The lorry’s live position is not available right now. This section updates by itself.
      </div>
    );
  }
  if (!MAPS_KEY || failed) {
    return <div className="rounded-md border border-dashed border-border px-3 py-2.5 text-[13px] text-ink-muted">The map could not load. The lorry position is {minutesSince(live.position.recordedAt, nowMs)} min old.</div>;
  }
  return (
    <APIProvider apiKey={MAPS_KEY} onError={() => setFailed(true)}>
      <LiveInner d={d} live={live} stale={stale} nowMs={nowMs} />
    </APIProvider>
  );
}

const MAP_PARAM = "map";

function useFullMap(doId: string): [boolean, () => void, () => void] {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isOpen = params.get(MAP_PARAM) === doId;
  const open = () => {
    const next = new URLSearchParams(params);
    next.set(MAP_PARAM, doId);
    navigate({ search: next.toString() }, { state: { mapOpenedHere: true } });
  };
  const close = () => {
    if ((location.state as { mapOpenedHere?: boolean } | null)?.mapOpenedHere) { navigate(-1); return; }
    const next = new URLSearchParams(params);
    next.delete(MAP_PARAM);
    navigate({ search: next.toString() }, { replace: true });
  };
  return [isOpen, open, close];
}

function LiveMap({ live, plate, stale, road, nowMs }: { live: LiveDo; plate: string | null; stale: boolean; road: ReturnType<typeof useRoad>; nowMs: number }) {
  const center = live.position ? { lat: live.position.lat, lng: live.position.lng } : { lat: 3.139, lng: 101.6869 };
  const age = live.position ? minutesSince(live.position.recordedAt, nowMs) : 0;
  return (
    <div className="relative h-full w-full">
      <Map defaultCenter={center} defaultZoom={12} gestureHandling="greedy" disableDefaultUI keyboardShortcuts={false} style={{ width: "100%", height: "100%" }}>
        <Overlay live={live} stale={stale} route={stale ? [] : road.data?.path ?? []} />
      </Map>
      {live.position ? (
        <span className="absolute left-3 top-3 rounded-full border bg-white px-2 py-0.5 text-[11px] font-semibold" style={{ color: stale ? "rgb(65,69,57)" : TEAL, borderColor: stale ? "rgb(208,212,204)" : "rgb(170,205,199)" }}>
          {stale ? `${age} min ago` : [plate, `${age} min ago`].filter(Boolean).join(" · ")}
        </span>
      ) : null}
    </div>
  );
}

function FullMap({ d, live, stale, road, nowMs, onClose }: { d: TrackedDo; live: LiveDo; stale: boolean; road: ReturnType<typeof useRoad>; nowMs: number; onClose: () => void }) {
  const crew = [d.lorry?.plate ? `Lorry ${d.lorry.plate}` : null, d.lorry?.driver ? `Driver ${d.lorry.driver}` : null].filter(Boolean).join(" · ");
  return createPortal(
    <div role="dialog" aria-label={`Map for ${d.doNumber ?? "DO"}`} className="fixed inset-0 z-[1000] flex flex-col bg-white">
      <div className="flex h-16 flex-none items-center gap-2.5 border-b border-border px-3">
        <button type="button" aria-label="Close map" onClick={onClose} className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-border bg-white"><X size={18} /></button>
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="text-[15px] font-bold text-ink">{d.doNumber ?? "DO"}</span><Chip k={chipOf(d)} /></div>
          {crew ? <div className="truncate text-[12px] text-ink-muted">{crew}</div> : null}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <LiveMap live={live} plate={d.lorry?.plate ?? null} stale={stale} road={road} nowMs={nowMs} />
      </div>
      <div className="relative -mt-4 flex-none rounded-t-2xl bg-white px-4 pb-4 pt-2.5" style={{ boxShadow: "0 -2px 12px rgba(0,0,0,0.12)", paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
        <div className="mx-auto mb-2.5 h-1 w-9 rounded bg-border" />
        <Status live={live} stale={stale} road={road} nowMs={nowMs} short />
        <Legend earlier={!stale && live.earlier.length > 0} />
      </div>
    </div>,
    document.body,
  );
}

function LiveInner({ d, live, stale, nowMs }: { d: TrackedDo; live: LiveDo; stale: boolean; nowMs: number }) {
  const road = useRoad(d, live, stale);
  const [isFull, openFull, closeFull] = useFullMap(d.doId);
  return (
    <div className="flex flex-col gap-2.5">
      <Status live={live} stale={stale} road={road} nowMs={nowMs} short={false} />
      <button
        type="button"
        onClick={openFull}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border bg-white text-[14px] font-semibold"
        style={{ borderColor: TEAL, color: TEAL }}
      >
        <MapIcon size={16} />Show map
      </button>
      {isFull ? <FullMap d={d} live={live} stale={stale} road={road} nowMs={nowMs} onClose={closeFull} /> : null}
    </div>
  );
}

function DoBlock({ d, nowMs, today, first }: { d: TrackedDo; nowMs: number; today: string; first: boolean }) {
  const isLive = d.state === "live" && !!d.live;
  const open = isLive || d.state === "before";
  return (
    <div className={first ? "" : "mt-3 border-t border-border-subtle pt-3"}>
      <DoHead d={d} />
      {crewLine(d) ? <div className="mt-0.5 text-[12px] text-ink-muted">{crewLine(d)}</div> : null}
      {isLive
        ? <div className="mt-2.5"><LiveBody d={d} live={d.live!} nowMs={nowMs} /></div>
        : <div className="mt-1 text-[13px] text-ink-secondary">{closedLine(d, today)}</div>}
      {open ? <div className="mt-3"><Progress at={progressStep(d)} /></div> : null}
    </div>
  );
}

function Body({ docNo }: { docNo: string }) {
  const q = useSoLiveLorries(docNo);
  const nowMs = q.data ? Date.parse(q.data.now) : 0;
  if (q.isLoading) return <div className="text-[13px] text-ink-muted">Loading deliveries…</div>;
  if (q.isError) return <div className="text-[13px] text-ink-muted">Delivery tracking could not load: {(q.error as Error).message}</div>;
  const today = todayMY();
  return <>{q.data!.dos.map((d, i) => <DoBlock key={d.doId} d={d} nowMs={nowMs} today={today} first={i === 0} />)}</>;
}

function useHasDos(docNo: string): boolean {
  const q = useSoLiveLorries(docNo);
  return !q.data || q.data.dos.length > 0;
}

/** Mobile SO page: the "Delivery tracking" card; hidden when the SO has no DO. */
export function SoDeliveryTrackingCard({ docNo }: { docNo: string }) {
  const [open, setOpen] = useLocalStorage<boolean>("so-delivery-tracking-open", true, undefined, (v) => v !== false);
  if (!useHasDos(docNo)) return null;
  return (
    <div className="card">
      <button
        type="button"
        className="card-h w-full text-left"
        style={{ justifyContent: "space-between" }}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="card-t">Delivery tracking</span>
        <span className="flex items-center gap-2 text-[11px] text-ink-muted">
          {open ? <span className="flex items-center gap-1"><RefreshCw size={11} />every 30 s</span> : "Show"}
          <ChevronDown size={16} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 150ms" }} />
        </span>
      </button>
      {open ? <div className="card-b"><Body docNo={docNo} /></div> : null}
    </div>
  );
}
