import { useInMemoryOnly } from "../lib/phonePlace";
import { useMemo, useState } from "react";
import { Route } from "lucide-react";
import { DateField } from "../vendor/scm/components/DateField";
import { todayMY } from "../../../shared/src/vendor/shared/format";
import { shiftIsoDate } from "../vendor/scm/lib/packing-list-model";
import { decodePolyline, useRoadDay } from "../vendor/scm/lib/lorry-routes-queries";
import { useVehiclePositions } from "../vendor/scm/lib/vehicle-positions";
import type { MapFocus } from "../vendor/scm/lib/delivery-map-model";
import type { AtRiskReason } from "../vendor/scm/lib/at-risk";
import { DeliveryMapPanel } from "../components/scm-v2/DeliveryMapPanel";
import { FleetDayStats } from "../pages/scm-v2/fleet-day/Stats";
import { RunStatusPill } from "../pages/scm-v2/fleet-day/LorryCard";
import { AttentionList, BoardPanel, DayListMessage, FleetRing } from "../pages/scm-v2/fleet-day/Panels";
import { RouteSuggestModal, savingOf, savingText, useRouteSuggestions, type PlateSuggestion } from "../pages/scm-v2/fleet-day/RouteSuggest";
import { attentionRowsOf, departLineOf, fleetSplitOf } from "../pages/scm-v2/fleet-day/control-room";
import { actualDepartOf, platekey, type FleetDocRow, type LorryRun } from "../pages/scm-v2/fleet-day/board-data";
import { PhoneRetry, readStateOf } from "./PhoneRetry";
import { useLastMileDay, useLastMileGeo } from "../pages/scm-v2/fleet-day/useLastMileDay";

const NO_AT_RISK: ReadonlyMap<string, AtRiskReason> = new Map<string, AtRiskReason>();

function LorryRow({ run, color, gpsLeftAt, shorter, open, onToggle, onOpenDoc, onSuggest }: {
  run: LorryRun;
  color: string;
  gpsLeftAt: string | null;
  shorter: { km: number; byRoad: boolean } | null;
  open: boolean;
  onToggle: () => void;
  onOpenDoc: (doc: FleetDocRow) => void;
  onSuggest: () => void;
}) {
  const r = run.rollup;
  const depart = departLineOf({
    actualAt: run.trip?.clock_in_at ?? actualDepartOf(run.docs),
    gpsLeftAt,
    plannedAt: run.trip?.planned_depart_at ?? null,
  });
  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2.5 text-left">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
        <span className="font-mono text-[13px] font-bold text-ink">{run.plate}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink-secondary">{run.driverName ?? "No driver"}</span>
        <RunStatusPill run={run} />
        <span className="w-full text-[11.5px] text-ink-muted">
          <span className="font-semibold text-ink-secondary">{r.delivered}/{r.drops} done</span>
          {r.late > 0 && <span className="font-semibold text-err"> · {r.late} late</span>}
          {depart && <span className={depart.noTap ? "font-semibold text-warning-text" : ""}> · {depart.text}</span>}
        </span>
      </button>
      {shorter != null && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-synced/40 bg-synced-bg/60 px-2.5 py-1.5 text-[12px]">
          <span className="flex min-w-0 items-center gap-1.5 text-primary-ink font-semibold">
            <Route size={13} strokeWidth={2} className="shrink-0" />
            <span>Shorter route: {savingText(shorter)}</span>
          </span>
          <button
            type="button"
            onClick={onSuggest}
            className="min-h-11 shrink-0 rounded-md bg-primary px-4 text-[13px] font-semibold text-white"
          >
            Review
          </button>
        </div>
      )}
      {open && (
        <ol className="mb-2 ml-4 space-y-1 border-l border-border-subtle pl-3">
          {run.docs.map((d, i) => (
            <li key={d.key}>
              <button type="button" onClick={() => onOpenDoc(d)} className="flex w-full flex-wrap items-baseline gap-x-2 text-left text-[12px]">
                <span className="tabular-nums text-ink-muted">{d.stopNo ?? i + 1}.</span>
                <span className="min-w-0 flex-1 truncate text-ink">{d.customer}</span>
                <span className={d.late ? "font-semibold text-err" : d.status === "done" ? "text-synced" : "text-ink-secondary"}>
                  {d.late ? "Late" : d.status === "done" ? "Delivered" : d.slotLabel}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** The Last Mile control room on a phone: the day's numbers, the fleet's state, the drops that need a person,
 *  and each lorry with its stops and the map. Reads the same day model as the desktop board; changes nothing. */
export function MobileLastMileBoard({ onBack, onOpen }: { onBack: () => void; onOpen: (soDocNo: string) => void }) {
  const today = todayMY();
  const [date, setDate] = useState(today);
  const [plate, setPlate] = useState<string | null>(null);
  const [mapOpen, setMapOpen] = useState(true);
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  useInMemoryOnly(selectedRef !== null, "view");
  const [suggestOpen, setSuggestOpen] = useState<{ run: LorryRun; suggestion: PlateSuggestion } | null>(null);
  const day = useLastMileDay(date, "");
  const dayRead = readStateOf(day.query);
  const { runs, runsByGps, stats, statusByRef, gpsLeftByLorry, trips } = day;
  const geo = useLastMileGeo({ date, region: "ALL", enabled: true, runs, tripCount: trips.length });
  const suggestions = useRouteSuggestions(runs, geo.pointByRef, geo.homeOfPlate);
  const roadDay = useRoadDay(date);
  const vehicles = useVehiclePositions(trips, mapOpen, date === today);
  const attention = useMemo(() => attentionRowsOf(runs, NO_AT_RISK), [runs]);
  const working = runsByGps.filter((r) => r.rollup.drops > 0);
  const focus = useMemo<MapFocus | null>(() => {
    const run = plate ? runs.find((r) => platekey(r.plate) === plate) : undefined;
    return run && plate ? { routeId: plate, refs: run.docs.map((d) => d.soDocNo) } : null;
  }, [plate, runs]);
  const routes = geo.lorryRoutes.routes.map((r) => {
    const id = runs.find((x) => platekey(x.plate) === platekey(r.title))?.lorryId;
    const poly = id ? roadDay.data?.get(id)?.polyline : null;
    return { ...r, roadLabel: null, roadPath: poly ? decodePolyline(poly) : null };
  });
  const openDoc = (d: FleetDocRow) => {
    setSelectedRef(d.soDocNo);
    if (d.rowType === "so") onOpen(d.soDocNo);
  };
  const showOnMap = (d: FleetDocRow) => {
    setMapOpen(true);
    setSelectedRef(d.soDocNo);
  };

  return (
    <div className="hz-m" style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button onClick={onBack} className="back" style={{ marginBottom: 4 }}>
              <span className="chev">‹</span> Back
            </button>
            <div className="eyebrow">Logistics</div>
            <div className="scr-title">Last Mile Board</div>
          </div>
        </div>
      </header>
      <div className="scroll hz-scroll space-y-3" style={{ padding: 12, paddingBottom: 40 }}>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous day" onClick={() => setDate(shiftIsoDate(date, -1))} className="h-9 rounded-md border border-border bg-surface px-3 text-[13px] font-semibold text-ink-secondary">‹</button>
          <DateField value={date} onChange={(iso) => setDate(iso || today)} className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-center text-[13px] font-semibold text-ink" />
          <button type="button" aria-label="Next day" onClick={() => setDate(shiftIsoDate(date, 1))} className="h-9 rounded-md border border-border bg-surface px-3 text-[13px] font-semibold text-ink-secondary">›</button>
          <button type="button" onClick={() => setDate(today)} disabled={date === today} className="h-9 rounded-md border border-border bg-surface px-3 text-[13px] font-semibold text-accent disabled:text-ink-muted">Today</button>
        </div>

        {dayRead.failed && (
          <div className="rounded-md border border-err bg-err-bg p-3 text-[12.5px]">
            <PhoneRetry text="Couldn't load this day." retrying={dayRead.retrying} onRetry={day.reload} />
          </div>
        )}

        <BoardPanel title="Today" count={null} tone="default" right={null}>
          <FleetDayStats stats={day.load === "ready" ? stats : null} live={null} atRisk={null} />
        </BoardPanel>

        <BoardPanel title="Fleet status" count={null} tone="default" right={null}>
          <FleetRing split={day.load === "ready" ? fleetSplitOf(runsByGps) : null} />
        </BoardPanel>

        <BoardPanel title="Needs attention" count={day.load === "ready" ? attention.length : "—"} tone="err" right={null}>
          <AttentionList rows={attention} load={day.load} onRetry={day.reload} onOpen={showOnMap} />
        </BoardPanel>

        <BoardPanel
          title="Lorries" count={day.load === "ready" ? working.length : "—"} tone="default"
          right={<button type="button" onClick={() => setMapOpen(!mapOpen)} aria-pressed={mapOpen} className="text-[12px] font-semibold text-accent">{mapOpen ? "Hide map" : "Show map"}</button>}
        >
          {mapOpen && (
            <DeliveryMapPanel
              className="mb-2"
              title="Day map"
              trafficToggle={false}
              onClose={() => setMapOpen(false)}
              pins={geo.mapPins}
              routes={routes}
              depot={geo.geo.data?.depot ? { lat: geo.geo.data.depot.lat, lng: geo.geo.data.depot.lng, label: geo.geo.data.depot.name } : null}
              focus={focus}
              onRouteClick={(id) => setPlate(plate === id ? null : id)}
              selectedRef={selectedRef}
              onPinClick={setSelectedRef}
              viewKey={`${date}|${plate ?? "ALL"}`}
              isLoading={geo.geo.isLoading || day.query.isLoading}
              statusByRef={statusByRef}
              routeStopRings
              fleetLook
              lorryList={false}
              mapHeight={320}
              vehicles={vehicles}
            />
          )}
          {day.load === "loading" || working.length === 0 ? (
            <DayListMessage load={day.load} empty="No lorry has a job on this day." failed="Couldn't load the lorries." onRetry={day.reload} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {working.map((r) => {
                const s = suggestions.get(platekey(r.plate));
                return (
                  <LorryRow
                    key={r.plate}
                    run={r}
                    color={geo.colorForPlate(platekey(r.plate))}
                    gpsLeftAt={r.lorryId ? gpsLeftByLorry.get(r.lorryId) ?? null : null}
                    shorter={savingOf(s)}
                    open={plate === platekey(r.plate)}
                    onToggle={() => setPlate(plate === platekey(r.plate) ? null : platekey(r.plate))}
                    onOpenDoc={openDoc}
                    onSuggest={() => { if (s) setSuggestOpen({ run: r, suggestion: s }); }}
                  />
                );
              })}
            </ul>
          )}
        </BoardPanel>
      </div>
      {suggestOpen && (
        <RouteSuggestModal
          run={suggestOpen.run}
          suggestion={suggestOpen.suggestion}
          date={date}
          onClose={() => setSuggestOpen(null)}
          onApplied={() => { void day.board.refetch(); void day.query.refetch(); }}
        />
      )}
    </div>
  );
}
