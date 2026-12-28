import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { APIProvider, Map, useMap, useMapsLibrary } from "@vis.gl/react-google-maps";
import { ChevronDown, Map as MapIcon, RefreshCw, Truck, X } from "lucide-react";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useIsDarkTheme } from "../../../lib/theme";
import { DARK_MAP_STYLES, NIGHT_LAND } from "../lib/fleet-map-view";
import { LORRY_BOX_PX, lorryBoxUrl, lorryBoxView, lorryTagText } from "../lib/lorry-icon";
import { FLEET_LINE, dashOf, type FleetTheme, type LineStyle } from "../lib/last-mile-map-model";
import { fmtTime, todayMY } from "../../../../../shared/src/vendor/shared/format";
import {
  DIRECTIONS_POLL_MS, STALE_AFTER_MIN, aboutDuration, arrivalMinutes, closedLine, minutesSince,
  inMiddle, progressStep, rowLine, shortDuration, stopsBefore, useSoLiveLorries, type LiveDo, type MapPoint, type TrackedDo,
} from "../lib/so-live-lorries";
import { useSoParcels, type SoParcel } from "../lib/so-parcels";
import { ParcelsNotOnMap, SoParcelRow } from "./SoParcelRow";
import { TrackProgress } from "./TrackProgress";

const MAPS_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? "";
const TEAL = "rgb(22,105,95)";
const TEAL_TEXT = "var(--hz-dk-primary-ink, rgb(22,105,95))";
const MUTED_TEXT = "var(--hz-dk-ink-secondary, rgb(65,69,57))";
const AMBER = "rgb(161,106,46)";
const BLUE = "#2563eb";
const MAX_FIT_ZOOM = 16;
const NIGHT_STOP = "#0d1613";
const DAY_STYLES: google.maps.MapTypeStyle[] = [];
const NIGHT_STYLES: google.maps.MapTypeStyle[] = DARK_MAP_STYLES;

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

const STEPS = ["Scheduled", "On the way", "Arrived", "Delivered"];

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

const LORRY_COLORS = [BLUE, "#ea580c", "#7c3aed", "#0d9488"];
const FADED_LINE = 0.1;
const FADED_MARK = 0.35;
const PAN_MIDDLE = 0.5;

function fleetLine(map: google.maps.Map, path: MapPoint[], color: string, style: LineStyle, z: number, alpha: number, theme: FleetTheme): google.maps.Polyline[] {
  const under = style.dashed ? [] : [
    new google.maps.Polyline({ path, map, clickable: false, strokeColor: color, strokeOpacity: FLEET_LINE.glowOpacity[theme] * alpha, strokeWeight: style.weight + FLEET_LINE.glowExtra, zIndex: z - 2 }),
    new google.maps.Polyline({ path, map, clickable: false, strokeColor: FLEET_LINE.casing[theme], strokeOpacity: FLEET_LINE.casingOpacity * alpha, strokeWeight: style.weight + FLEET_LINE.casingExtra, zIndex: z - 1 }),
  ];
  const d = dashOf(style.weight);
  const dash = { icon: { path: d.path, strokeColor: color, strokeOpacity: style.opacity * alpha, scale: d.scale }, offset: "0", repeat: `${d.repeatPx}px` };
  const arrow = { icon: { path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 2.4, fillColor: style.dashed ? color : "#ffffff", fillOpacity: alpha, strokeColor: style.dashed ? "#ffffff" : color, strokeOpacity: alpha, strokeWeight: 1 }, offset: "30px", repeat: "90px" };
  const line = new google.maps.Polyline({
    path, map, clickable: false, zIndex: z, strokeColor: color, strokeOpacity: style.dashed ? 0 : style.opacity * alpha, strokeWeight: style.weight,
    icons: [...(style.dashed ? [dash] : []), arrow],
  });
  return [...under, line];
}

type MapLorry = { d: TrackedDo; live: LiveDo; stale: boolean; color: string };

function isStale(live: LiveDo, nowMs: number): boolean {
  return !!live.position && minutesSince(live.position.recordedAt, nowMs) > STALE_AFTER_MIN;
}

function LorryLayer({ l, faded, onPick }: { l: MapLorry; faded: boolean; onPick: (() => void) | null }) {
  const map = useMap();
  const road = useRoad(l.d, l.live, l.stale);
  const route = l.stale ? null : road.data?.path ?? null;
  const { live, color, stale } = l;
  const night = useIsDarkTheme();
  const plate = l.d.lorry?.plate ?? null;
  useEffect(() => {
    if (!map || typeof google === "undefined") return;
    const objs: Array<{ setMap: (m: google.maps.Map | null) => void }> = [];
    const heard: google.maps.MapsEventListener[] = [];
    const alpha = faded ? FADED_LINE : 1;
    const z = faded ? -50 : 0;
    const markOpacity = faded ? FADED_MARK : 1;
    const theme = night ? "night" : "day";
    if (live.driven.length >= 2) objs.push(...fleetLine(map, live.driven, color, FLEET_LINE.driven, 110 + z, alpha, theme));
    if (route && route.length >= 2) objs.push(...fleetLine(map, route, color, FLEET_LINE.toGo, 100 + z, alpha, theme));
    live.earlier.forEach((e, i) => {
      if (!e.point) return;
      objs.push(new google.maps.Marker({ position: e.point, map, opacity: markOpacity, zIndex: 900 + z, title: "Stop before yours", icon: { path: google.maps.SymbolPath.CIRCLE, scale: 10, fillColor: night ? NIGHT_STOP : "#ffffff", fillOpacity: 1, strokeColor: color, strokeWeight: 3 }, label: { text: String(i + 1), color: night ? "#ffffff" : color, fontWeight: "bold", fontSize: "11px" } }));
    });
    if (live.customer) objs.push(new google.maps.Marker({ position: live.customer, map, zIndex: 1000, title: "Customer", icon: circle(TEAL, 11) }));
    if (live.position) {
      const off = stale || live.position.ignition === false;
      const tag = lorryTagText(plate ?? "Lorry", live.position.recordedAt, off ? "off" : "live", Date.now());
      const lorry = new google.maps.Marker({
        position: { lat: live.position.lat, lng: live.position.lng }, map, opacity: markOpacity, zIndex: 2000 + z, title: tag, clickable: onPick != null,
        label: night
          ? { text: tag, color: off ? "#9aa7a2" : "#ffffff", fontWeight: "600", fontSize: "11px", className: "map-halo-label-night" }
          : { text: tag, color: off ? "#4b5563" : color, fontWeight: "600", fontSize: "11px", className: "map-halo-label" },
        icon: {
          url: lorryBoxUrl(color, live.position.heading, off ? "off" : "moving", lorryBoxView(live.position.heading), false),
          scaledSize: new google.maps.Size(LORRY_BOX_PX.w, LORRY_BOX_PX.h),
          anchor: new google.maps.Point(LORRY_BOX_PX.w / 2, LORRY_BOX_PX.h / 2),
          labelOrigin: new google.maps.Point(LORRY_BOX_PX.w / 2, LORRY_BOX_PX.h + 6),
        },
      });
      if (onPick) heard.push(lorry.addListener("click", onPick));
      objs.push(lorry);
    }
    return () => { for (const h of heard) h.remove(); for (const o of objs) o.setMap(null); };
  }, [map, live, plate, color, stale, route, faded, onPick, night]);
  return null;
}

function FitAll({ lorries }: { lorries: MapLorry[] }) {
  const map = useMap();
  const fittedFor = useRef("");
  const key = lorries.map((l) => l.d.doId).join("|");
  useEffect(() => {
    if (!map || typeof google === "undefined" || fittedFor.current === key) return;
    const bounds = new google.maps.LatLngBounds();
    for (const { live } of lorries) {
      if (live.position) bounds.extend({ lat: live.position.lat, lng: live.position.lng });
      if (live.customer) bounds.extend(live.customer);
      for (const e of live.earlier) if (e.point) bounds.extend(e.point);
    }
    if (bounds.isEmpty()) return;
    map.fitBounds(bounds, 56);
    google.maps.event.addListenerOnce(map, "idle", () => { if ((map.getZoom() ?? 0) > MAX_FIT_ZOOM) map.setZoom(MAX_FIT_ZOOM); });
    fittedFor.current = key;
  }, [map, key, lorries]);
  return null;
}

function PanToPicked({ at }: { at: MapPoint | null }) {
  const map = useMap();
  useEffect(() => {
    if (!map || !at || typeof google === "undefined") return;
    const b = map.getBounds();
    if (!b) return;
    const ne = b.getNorthEast();
    const sw = b.getSouthWest();
    if (!inMiddle(at, { north: ne.lat(), east: ne.lng(), south: sw.lat(), west: sw.lng() }, PAN_MIDDLE)) map.panTo(at);
  }, [map, at]);
  return null;
}

function Legend({ earlier, color }: { earlier: boolean; color: string }) {
  const item = (swatch: ReactNode, text: string) => <span className="flex items-center gap-1.5">{swatch}{text}</span>;
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-muted">
      {item(<span className="inline-block h-[4px] w-4 rounded" style={{ background: color }} />, "Driven today")}
      {item(<span className="inline-block h-[3px] w-4" style={{ backgroundImage: `repeating-linear-gradient(90deg, ${color} 0 5px, transparent 5px 8px)` }} />, "Planned route")}
      {earlier ? item(<span className="inline-block h-2.5 w-2.5 rounded-full border-2 bg-surface" style={{ borderColor: color }} />, "Stop before yours") : null}
    </div>
  );
}

function Status({ live, stale, road, nowMs, short, head }: { live: LiveDo; stale: boolean; road: ReturnType<typeof useRoad>; nowMs: number; short: boolean; head: boolean }) {
  const label = !head ? null : <div className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.18em] text-ink-muted">Estimated arrival</div>;
  const big = (t: string, muted = false) => !head ? null : <div className="mt-0.5 text-[24px] font-bold" style={{ color: muted ? MUTED_TEXT : TEAL_TEXT }}>{t}</div>;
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

const MAP_PARAM = "map";
const MAP_VALUE = "lorries";

function useFullMap(docNo: string): [boolean, () => void, () => void] {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const isOpen = params.get(MAP_PARAM) != null;
  const open = () => {
    const next = new URLSearchParams(params);
    next.set(MAP_PARAM, MAP_VALUE);
    navigate({ pathname: `/scm/sales-orders/${encodeURIComponent(docNo)}`, search: next.toString() }, { state: { mapOpenedHere: true } });
  };
  const close = () => {
    if ((location.state as { mapOpenedHere?: boolean } | null)?.mapOpenedHere) { navigate(-1); return; }
    const next = new URLSearchParams(params);
    next.delete(MAP_PARAM);
    navigate({ search: next.toString() }, { replace: true });
  };
  return [isOpen, open, close];
}

function SheetRow({ l, many, nowMs, faded, picked, onPick }: { l: MapLorry; many: boolean; nowMs: number; faded: boolean; picked: boolean; onPick: (() => void) | null }) {
  const road = useRoad(l.d, l.live, l.stale);
  return (
    <div className={`${many ? "border-t border-border-subtle pt-2.5 first:border-t-0 first:pt-0" : ""} transition-opacity duration-200`} style={{ opacity: faded ? 0.45 : 1 }}>
      {many ? (
        <button
          type="button"
          aria-pressed={picked}
          onClick={onPick ?? undefined}
          className="mb-1 flex min-h-[44px] w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-[12px] font-semibold text-ink"
          style={{ background: picked ? "var(--hz-dk-surface-2, rgb(241,245,249))" : undefined }}
        >
          <span className="inline-block h-2.5 w-2.5 flex-none rounded-full" style={{ background: l.color }} />
          <span className="min-w-0 flex-1 truncate">{[l.d.doNumber ?? "DO", l.d.lorry?.plate ? `Lorry ${l.d.lorry.plate}` : null].filter(Boolean).join(" · ")}</span>
          <span className="flex-none text-[11px] font-medium text-ink-muted">{picked ? "Show all" : "Show only this"}</span>
        </button>
      ) : null}
      <Status live={l.live} stale={l.stale} road={road} nowMs={nowMs} short head />
    </div>
  );
}

function FullMap({ docNo, dos, parcels, nowMs, onClose }: { docNo: string; dos: TrackedDo[]; parcels: readonly SoParcel[]; nowMs: number; onClose: () => void }) {
  const tracked = useSoLiveLorries(docNo, true);
  const lorries = useMemo<MapLorry[]>(() => onTheRoad(dos)
    .map((d, i) => {
      const driven = tracked.data?.dos.find((x) => x.doId === d.doId)?.live?.driven;
      const live = driven ? { ...d.live!, driven } : d.live!;
      return { d, live, stale: isStale(live, nowMs), color: LORRY_COLORS[i % LORRY_COLORS.length] };
    }), [dos, tracked.data, nowMs]);
  const night = useIsDarkTheme();
  const many = lorries.length > 1;
  const one = lorries.length === 1 ? lorries[0] : null;
  const [picked, setPicked] = useState<string | null>(null);
  const pickers = useMemo(() => new globalThis.Map(lorries.map((l) => [l.d.doId, () => setPicked((p) => (p === l.d.doId ? null : l.d.doId))])), [lorries]);
  const isFaded = (doId: string) => many && picked != null && picked !== doId;
  const pickedPos = lorries.find((l) => l.d.doId === picked)?.live.position ?? null;
  const panTarget = useMemo(() => (pickedPos ? { lat: pickedPos.lat, lng: pickedPos.lng } : null), [picked]); // eslint-disable-line react-hooks/exhaustive-deps -- pan once per pick, not on every 30 s position poll
  const sub = one
    ? [one.d.lorry?.plate ? `Lorry ${one.d.lorry.plate}` : null, one.d.lorry?.driver ? `Driver ${one.d.lorry.driver}` : null].filter(Boolean).join(" · ")
    : `${lorries.length} lorries on the road`;
  const first = lorries[0]?.live.position;
  const center = first ? { lat: first.lat, lng: first.lng } : { lat: 3.139, lng: 101.6869 };
  const age = one?.live.position ? minutesSince(one.live.position.recordedAt, nowMs) : 0;
  return createPortal(
    <div role="dialog" aria-label={`Map for ${docNo}`} className="fixed inset-0 z-[1000] flex flex-col bg-surface text-ink">
      <div className="flex h-16 flex-none items-center gap-2.5 border-b border-border px-3">
        <button type="button" aria-label="Close map" onClick={onClose} className="flex h-9 w-9 flex-none items-center justify-center rounded-full border border-border bg-surface"><X size={18} /></button>
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="text-[15px] font-bold text-ink">{docNo}</span>{one ? <Chip k={chipOf(one.d)} /> : null}</div>
          {sub ? <div className="truncate text-[12px] text-ink-muted">{sub}</div> : null}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <Map defaultCenter={center} defaultZoom={12} gestureHandling="greedy" disableDefaultUI keyboardShortcuts={false} styles={night ? NIGHT_STYLES : DAY_STYLES} {...(night ? { backgroundColor: NIGHT_LAND } : {})} style={{ width: "100%", height: "100%" }}>
          {lorries.map((l) => <LorryLayer key={l.d.doId} l={l} faded={isFaded(l.d.doId)} onPick={many ? pickers.get(l.d.doId) ?? null : null} />)}
          <FitAll lorries={lorries} />
          <PanToPicked at={panTarget} />
        </Map>
        {one ? (
          <span className="absolute left-3 top-3 rounded-full border bg-surface px-2 py-0.5 text-[11px] font-semibold" style={{ color: one.stale ? MUTED_TEXT : TEAL_TEXT, borderColor: one.stale ? "var(--hz-dk-border, rgb(208,212,204))" : "var(--hz-dk-border, rgb(170,205,199))" }}>
            {one.stale ? `${age} min ago` : [one.d.lorry?.plate ?? null, `${age} min ago`].filter(Boolean).join(" · ")}
          </span>
        ) : null}
      </div>
      <div className="relative -mt-4 flex max-h-[45%] flex-none flex-col rounded-t-2xl bg-surface px-4 pb-4 pt-2.5" style={{ boxShadow: "0 -2px 12px rgba(0,0,0,0.12)", paddingBottom: "max(16px, env(safe-area-inset-bottom))" }}>
        <div className="mx-auto mb-2.5 h-1 w-9 flex-none rounded bg-border" />
        <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto overflow-x-hidden pr-2">
          {lorries.map((l) => <SheetRow key={l.d.doId} l={l} many={many} nowMs={nowMs} faded={isFaded(l.d.doId)} picked={picked === l.d.doId} onPick={pickers.get(l.d.doId) ?? null} />)}
          <ParcelsNotOnMap parcels={parcels} />
        </div>
        <Legend earlier={lorries.some((l) => !l.stale && l.live.earlier.length > 0)} color={one ? one.color : "var(--hz-dk-ink-secondary, #4b5563)"} />
      </div>
    </div>,
    document.body,
  );
}

function SoFullMap({ docNo, dos, parcels, nowMs }: { docNo: string; dos: TrackedDo[]; parcels: readonly SoParcel[]; nowMs: number }) {
  const [isOpen, , close] = useFullMap(docNo);
  const [failed, setFailed] = useState(false);
  if (!isOpen || !MAPS_KEY || failed) return null;
  return (
    <APIProvider apiKey={MAPS_KEY} onError={() => setFailed(true)}>
      <FullMap docNo={docNo} dos={dos} parcels={parcels} nowMs={nowMs} onClose={close} />
    </APIProvider>
  );
}

function RowEta({ d, live, nowMs }: { d: TrackedDo; live: LiveDo; nowMs: number }) {
  const stale = isStale(live, nowMs);
  const road = useRoad(d, live, stale);
  const posAge = live.position ? minutesSince(live.position.recordedAt, nowMs) : 0;
  let big = "Soon";
  let small: string | null = null;
  let muted = true;
  if (stale) small = `GPS ${posAge} min ago`;
  else if (live.customer && road.data) {
    const mins = arrivalMinutes(road.data.legSeconds, live.earlier.map((e) => e.unloadMin));
    big = shortDuration(mins);
    small = `~${fmtTime(road.data.at + mins * 60_000)}`;
    muted = false;
  } else if (live.customer && !road.isError) big = "…";
  return (
    <div className="flex-none text-right">
      <div className="text-[17px] font-bold leading-tight" style={{ color: muted ? MUTED_TEXT : TEAL_TEXT }}>{big}</div>
      {small ? <div className="text-[11px] text-ink-muted">{small}</div> : null}
    </div>
  );
}

function LiveDetail({ d, live, nowMs }: { d: TrackedDo; live: LiveDo; nowMs: number }) {
  const stale = isStale(live, nowMs);
  const road = useRoad(d, live, stale);
  return <Status live={live} stale={stale} road={road} nowMs={nowMs} short={false} head={false} />;
}

function DoDetail({ d, nowMs, today, mapsOk }: { d: TrackedDo; nowMs: number; today: string; mapsOk: boolean }) {
  const live = d.state === "live" ? d.live : null;
  let body: ReactNode;
  if (!live) body = <div className="text-[13px] text-ink-secondary">{closedLine(d, today)}</div>;
  else if (!live.position) {
    body = (
      <div className="rounded-md border px-3 py-2.5 text-[13px] text-ink-secondary" style={{ background: "var(--hz-dk-warning-bg, rgb(246,241,233))", borderColor: "var(--hz-dk-warning-line, rgb(229,214,190))" }}>
        <b className="font-semibold text-ink">Arriving soon.</b> The lorry’s live position is not available right now. This section updates by itself.
      </div>
    );
  } else if (!mapsOk) body = <div className="text-[13px] text-ink-muted">The arrival time could not load. The lorry position is {minutesSince(live.position.recordedAt, nowMs)} min old.</div>;
  else body = <LiveDetail d={d} live={live} nowMs={nowMs} />;
  return (
    <div className="flex flex-col gap-3 pb-4">
      {crewLine(d) ? <div className="text-[12px] text-ink-muted">{crewLine(d)}</div> : null}
      {body}
      {live || d.state === "before" ? <TrackProgress steps={STEPS} at={progressStep(d)} /> : null}
    </div>
  );
}

function DoRow({ d, color, icon, nowMs, today, mapsOk, first, expanded, onToggle }: {
  d: TrackedDo; color: string | null; icon: boolean; nowMs: number; today: string; mapsOk: boolean; first: boolean; expanded: boolean; onToggle: () => void;
}) {
  const live = d.state === "live" && d.live?.position ? d.live : null;
  return (
    <div className={first ? "" : "border-t border-border-subtle"}>
      <button type="button" aria-expanded={expanded} onClick={onToggle} className="flex min-h-[60px] w-full cursor-pointer items-center gap-3 py-3.5 text-left">
        {icon ? <Truck size={18} className="flex-none text-ink-muted" /> : null}
        {color ? <span className="inline-block h-2.5 w-2.5 flex-none rounded-full" style={{ background: color }} /> : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[14px] font-semibold" style={{ color: TEAL_TEXT }}>{d.doNumber ?? "DO"}</span>
            <Chip k={chipOf(d)} />
          </div>
          <div className="mt-1 truncate text-[12px] text-ink-muted">{rowLine(d, today)}</div>
        </div>
        {live && mapsOk ? <RowEta d={d} live={live} nowMs={nowMs} /> : null}
        <ChevronDown size={16} className="flex-none text-ink-muted" style={{ transform: expanded ? "rotate(180deg)" : undefined, transition: "transform 150ms" }} />
      </button>
      {expanded ? <DoDetail d={d} nowMs={nowMs} today={today} mapsOk={mapsOk} /> : null}
    </div>
  );
}

function onTheRoad(dos: TrackedDo[]): TrackedDo[] {
  return dos.filter((d) => d.state === "live" && !!d.live?.position);
}

function Rows({ docNo, dos, parcels, nowMs, mapsOk }: { docNo: string; dos: TrackedDo[]; parcels: readonly SoParcel[]; nowMs: number; mapsOk: boolean }) {
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({});
  const today = todayMY();
  const only = dos.length + parcels.length === 1;
  const road = onTheRoad(dos);
  const colorOf = (d: TrackedDo) => {
    const i = road.indexOf(d);
    return road.length > 1 && i >= 0 ? LORRY_COLORS[i % LORRY_COLORS.length] : null;
  };
  const isOpen = (id: string) => chosen[id] ?? only;
  const toggle = (id: string) => setChosen({ ...chosen, [id]: !isOpen(id) });
  return (
    <>
      {dos.map((d, i) => (
        <DoRow
          key={d.doId} d={d} color={colorOf(d)} icon={parcels.length > 0} nowMs={nowMs} today={today} mapsOk={mapsOk} first={i === 0}
          expanded={isOpen(d.doId)} onToggle={() => toggle(d.doId)}
        />
      ))}
      {parcels.map((p, i) => (
        <SoParcelRow key={p.doId} p={p} first={dos.length + i === 0} expanded={isOpen(p.doId)} onToggle={() => toggle(p.doId)} />
      ))}
      {road.length > 0 ? <SoFullMap docNo={docNo} dos={dos} parcels={parcels} nowMs={nowMs} /> : null}
    </>
  );
}

function Body({ docNo }: { docNo: string }) {
  const q = useSoLiveLorries(docNo, false);
  const parcels = useSoParcels(docNo);
  const [failed, setFailed] = useState(false);
  if (q.isLoading) return <div className="text-[13px] text-ink-muted">Loading deliveries…</div>;
  if (q.isError) return <div className="text-[13px] text-ink-muted">Delivery tracking could not load: {(q.error as Error).message}</div>;
  const nowMs = Date.parse(q.data!.now);
  const mapsOk = !!MAPS_KEY && !failed;
  const rows = (
    <>
      <Rows docNo={docNo} dos={q.data!.dos} parcels={parcels.data ?? []} nowMs={nowMs} mapsOk={mapsOk} />
      {parcels.isError && !parcels.data ? <div className="text-[13px] text-ink-muted">The SPX parcels could not load: {parcels.error.message}</div> : null}
    </>
  );
  return mapsOk ? <APIProvider apiKey={MAPS_KEY} onError={() => setFailed(true)}>{rows}</APIProvider> : rows;
}

function MapButton({ docNo }: { docNo: string }) {
  const [, open] = useFullMap(docNo);
  return (
    <button
      type="button"
      aria-label="Show map"
      onClick={open}
      className="flex h-8 flex-none cursor-pointer items-center gap-1 rounded-full border bg-white px-2.5 text-[12px] font-semibold"
      style={{ borderColor: TEAL, color: TEAL }}
    >
      <MapIcon size={13} />Map
    </button>
  );
}

/** Mobile SO page: the "Delivery tracking" card; lorry DOs and SPX parcels; hidden when the SO has neither. One Map button in the header opens every lorry of the SO on one map. */
export function SoDeliveryTrackingCard({ docNo }: { docNo: string }) {
  const [open, setOpen] = useLocalStorage<boolean>("so-delivery-tracking-open", true, undefined, (v) => v !== false);
  const q = useSoLiveLorries(docNo, false);
  const parcels = useSoParcels(docNo);
  if (q.data?.dos.length === 0 && parcels.data?.length === 0) return null;
  const hasMap = !!MAPS_KEY && onTheRoad(q.data?.dos ?? []).length > 0;
  return (
    <div className="card">
      <div className="card-h" style={{ gap: 12 }}>
        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer text-left"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="card-t">Delivery tracking</span>
        </button>
        {hasMap ? <MapButton docNo={docNo} /> : null}
        <button
          type="button"
          aria-label={open ? "Hide tracking" : "Show tracking"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex flex-none cursor-pointer items-center gap-2 text-[11px] text-ink-muted"
        >
          {open ? <span className="flex items-center gap-1"><RefreshCw size={11} />every 30 s</span> : "Show"}
          <ChevronDown size={16} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 150ms" }} />
        </button>
      </div>
      {open ? <div className="card-b"><Body docNo={docNo} /></div> : null}
    </div>
  );
}
