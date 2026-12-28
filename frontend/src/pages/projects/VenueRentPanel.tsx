// Project Overview · Venue rent (owner 2026-10-23): what each venue costs per
// square metre (the booth size is keyed in m2, as on the event page) and per day, and - click a venue - what each operator (organizer)
// charges there, to see who charges the most. Events of the period with a
// rental and a booth size.
import { useState } from "react";
import { Panel, Toggle, useTableSort } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { formatCurrency } from "../../lib/utils";
import { figuresOf, type OvProject } from "./projectOverviewModel";

const money = (n: number | null) => (n == null ? "—" : formatCurrency(n));
const days = (p: OvProject) => {
  if (!p.startDate) return 0;
  const a = Date.parse(`${p.startDate}T00:00:00Z`); const b = Date.parse(`${(p.endDate ?? p.startDate)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 86400000) + 1 : 0;
};

type Row = { key: string; events: number; rent: number; sqm: number; sqmDays: number; eventDays: number };
const rowOf = (key: string, ps: OvProject[]): Row => {
  const r: Row = { key, events: 0, rent: 0, sqm: 0, sqmDays: 0, eventDays: 0 };
  for (const p of ps) {
    const rent = figuresOf(p).rental; const sqm = p.sizeSqm ?? 0; const d = days(p);
    r.events += 1; r.rent += rent; r.sqm += sqm; r.sqmDays += sqm * d; r.eventDays += d;
  }
  return r;
};
const perSqm = (r: Row) => (r.sqm > 0 ? r.rent / r.sqm : null);
const perSqmDay = (r: Row) => (r.sqmDays > 0 ? r.rent / r.sqmDays : null);
const perDay = (r: Row) => (r.eventDays > 0 ? r.rent / r.eventDays : null);
const perEvent = (r: Row) => (r.events > 0 ? r.rent / r.events : null);
const value = (r: Row, k: string) =>
  k === "key" ? r.key : k === "events" ? r.events : k === "perEvent" ? perEvent(r) : k === "perSqm" ? perSqm(r) : k === "perSqmDay" ? perSqmDay(r) : perDay(r);

type GroupBy = "venue" | "organizer" | "state";
const name = (v: string | null) => (v ?? "—").trim().toUpperCase() || "—";
const GROUP: Record<GroupBy, { head: string; below: string; key: (p: OvProject) => string; under: (p: OvProject) => string }> = {
  venue: { head: "Venue", below: "its organizers", key: (p) => name(p.venue), under: (p) => name(p.organizer) },
  organizer: { head: "Organizer", below: "its venues", key: (p) => name(p.organizer), under: (p) => name(p.venue) },
  state: { head: "State", below: "its venues", key: (p) => name(p.state), under: (p) => name(p.venue) },
};

export function VenueRentPanel({ projects, periodLabel }: { projects: OvProject[]; periodLabel: string }) {
  const small = useSmallViewport();
  /* A fair's booth rent; a showroom's months are not a booth (owner 2026-12-09). */
  const usable = projects.filter((p) => !p.month && p.venue && (p.sizeSqm ?? 0) > 0 && figuresOf(p).rental > 0 && days(p) > 0);
  /* Rank by venue, organizer or state (owner 2026-11-04); a row opens to the next one down. */
  const [groupBy, setGroupBy] = useState<GroupBy>("venue");
  const byVenue = new Map<string, OvProject[]>();
  for (const p of usable) { const k = GROUP[groupBy].key(p); byVenue.set(k, [...(byVenue.get(k) ?? []), p]); }
  const venues = [...byVenue.entries()].map(([k, ps]) => rowOf(k, ps)).sort((a, b) => b.events - a.events);
  const [all, setAll] = useState(false);
  const shown = all || small ? venues : venues.slice(0, 10);
  const { sorted, sort, toggle } = useTableSort(shown, value);
  const skipped = projects.filter((p) => !p.month && p.venue && figuresOf(p).rental > 0 && !((p.sizeSqm ?? 0) > 0)).length;
  const dearest = venues.filter((v) => perSqm(v) != null).sort((a, b) => (perSqm(b) ?? 0) - (perSqm(a) ?? 0)).shift();
  const under = GROUP[groupBy].under;
  const below = (v: Row): Row[] => {
    const its = byVenue.get(v.key) ?? [];
    return [...new Set(its.map(under))].map((o) => rowOf(o, its.filter((p) => under(p) === o))).sort((a, b) => (perSqm(b) ?? 0) - (perSqm(a) ?? 0));
  };
  const figures: Array<Figure<Row>> = [
    { k: "key", label: GROUP[groupBy].head, left: true, phone: "name", tone: () => "max-w-[320px] truncate font-medium", cell: (r) => r.key },
    { k: "events", label: "Events", phone: "line", cell: (r) => r.events, say: (r) => `${r.events} ${r.events === 1 ? "event" : "events"}` },
    { k: "perEvent", label: "Rent per event", phone: "line", cell: (r) => money(perEvent(r)), say: (r) => (perEvent(r) == null ? null : `${money(perEvent(r))} an event`) },
    { k: "perSqm", label: "Rent per m²", phone: "main", tone: () => "font-semibold", cell: (r) => money(perSqm(r)) },
    { k: "perSqmDay", label: "Per m² per day", phone: "more", cell: (r) => money(perSqmDay(r)) },
    { k: "perDay", label: "Rent per day", phone: "more", cell: (r) => money(perDay(r)) },
  ];
  return (
    <Panel phone="closed" title="Venue rent" note={dearest ? `Highest: ${dearest.key}, ${money(perSqm(dearest))} per m²` : periodLabel} how={[
      `Rent per m²: the total rent ÷ the total booth area typed on the events. Per day counts the event's days, from start to end. ${periodLabel}, most visited first.`,
      `Open a row to see ${GROUP[groupBy].below}, the highest rent per m² first.`,
      ...(skipped ? [`${skipped} event${skipped === 1 ? "" : "s"} with a rental but no booth size ${skipped === 1 ? "is" : "are"} left out.`] : []),
    ]}
      right={<span className="flex flex-wrap items-center gap-3"><Toggle value={groupBy} onChange={setGroupBy} options={[["venue", "Venue"], ["organizer", "Organizer"], ["state", "State"]]} />{!small && venues.length > 10 ? <button type="button" className="text-[12px] text-primary hover:underline" onClick={() => setAll(!all)}>{all ? "Top 10" : `All ${venues.length}`}</button> : null}</span>}>
      <FigureTable key={groupBy} rows={sorted} figures={figures} rowKey={(r) => r.key} onRow={null} rowAction={null} sort={{ state: sort, onSort: toggle }} under={below} empty="No event in this period has both a rental and a booth size." />
    </Panel>
  );
}
