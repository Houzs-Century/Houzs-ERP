// Logistic Overview · day by day and by region (owner, 2026-10-17): per day the
// orders delivered, their amount, the average order, how many lorries went out
// and the average a lorry carried; per region the same money in one table.
import { useState } from "react";
import { withMoney } from "./logisticMoney";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import { Panel, Toggle } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { Columns, PALETTE, TONE } from "../../components/scm-v2/Charts";

export type DayRow = { date: string; orders: number; amountSen: number; avgOrderSen: number | null; lorries: number; lorryOrders: number; perLorrySen: number | null };
export type RegionRow = { region: string; orders: number; amountSen: number; avgOrderSen: number | null };
export type LorryRow = { lorry: string; internal: boolean; daysOut: number; fairTrips: number; stockTrips: number; usedDays: number; trips: number; otherTrips: number; doOrders: number; serviceOrders: number; workingDays: number; downDays: number; occupancyPct: number | null; orders: number; amountSen: number; perDayOutSen: number | null };
export type LorryDay = { date: string; lorry: string; orders: number; amountSen: number };
/** Open the delivery orders behind a figure (title, which DOs). */
export type DoDrill = (title: string, keep: (d: { date: string; region: string; lorry: string | null }) => boolean) => void;

const dd = (d: string) => d.slice(5).replace("-", "/");
const money = (x: number | null) => (x == null ? "—" : fmtSen(x));
/** Capacity: 100% and over is a lorry earning its day, under is not (owner 2026-11-07). */
export const capacityTone = (pct: number | null) => ((pct ?? 0) >= 100 ? TONE.good : TONE.bad);

export function LogisticDailySection({ days, regions, region, setRegion, day, setDay, onDrill, showMoney }: { showMoney: boolean; days: DayRow[]; regions: RegionRow[]; region: string | null; setRegion: (r: string | null) => void; day: string | null; setDay: (d: string | null) => void; onDrill: DoDrill }) {
  const small = useSmallViewport();
  const [pick, setBy] = useState<"amount" | "orders">("amount");
  const by = showMoney ? pick : "orders";
  const amt = by === "amount";
  const shown = days.filter((x) => x.orders);
  const tot = days.reduce((a, x) => ({ orders: a.orders + x.orders, amountSen: a.amountSen + x.amountSen, lorries: a.lorries + x.lorries, lorryOrders: a.lorryOrders + x.lorryOrders }), { orders: 0, amountSen: 0, lorries: 0, lorryOrders: 0 });
  const lorrySen = days.reduce((a, x) => a + (x.perLorrySen ?? 0) * x.lorries, 0);
  const best = showMoney && shown.length > 1 ? shown.reduce((a, x) => (x.amountSen > a.amountSen ? x : a)) : null;
  const topRegion = showMoney && regions.length > 1 ? regions.reduce((a, x) => (x.amountSen > a.amountSen ? x : a)) : null;
  const regionTotal = regions.reduce((a, r) => a + r.amountSen, 0);
  const regionMax = Math.max(1, ...regions.map((r) => (amt ? r.amountSen : r.orders)));
  const ordersOf = (d: string, r: string | null) => onDrill(`Delivered on ${fmtDate(d)}${r ? ` · ${r}` : ""}`, (x) => x.date === d && (!r || x.region === r));
  const byDay: Array<Figure<DayRow>> = [
    { k: "date", label: "Date", left: true, phone: "name", cell: (x) => fmtDate(x.date), total: "Total" },
    { k: "orders", label: "Orders", phone: amt ? "line" : "main", cell: (x) => x.orders, say: (x) => `${x.orders} order${x.orders === 1 ? "" : "s"}`, total: tot.orders },
    { k: "amount", label: "Delivered amount", phone: amt ? "main" : "line", cell: (x) => fmtSen(x.amountSen), say: (x) => fmtSen(x.amountSen), total: fmtSen(tot.amountSen) },
    { k: "average", label: "Average order", phone: "line", cell: (x) => money(x.avgOrderSen), say: (x) => (x.avgOrderSen == null ? null : `${fmtSen(x.avgOrderSen)} an order`), total: tot.orders ? fmtSen(Math.round(tot.amountSen / tot.orders)) : "—" },
    { k: "lorries", label: "Delivery lorries", phone: "line", cell: (x) => x.lorries || "—", say: (x) => (x.lorries ? `${x.lorries} ${x.lorries === 1 ? "lorry" : "lorries"}` : null), total: tot.lorries ? `${tot.lorries} lorry-days` : "" },
    { k: "perLorry", label: "Average per delivery lorry", phone: "line", cell: (x) => money(x.perLorrySen), say: (x) => (x.perLorrySen == null ? null : `${fmtSen(x.perLorrySen)} a lorry`), total: tot.lorries ? fmtSen(Math.round(lorrySen / tot.lorries)) : "" },
  ];
  const byRegion: Array<Figure<RegionRow>> = [
    { k: "region", label: "Region", left: true, phone: "name", cell: (r) => r.region },
    { k: "bar", label: " ", left: true, phone: "off", tone: () => "w-[28%]", cell: (r) => (
      <div className="h-2 rounded-full bg-surface-2"><div className="h-2 rounded-full" style={{ width: `${((amt ? r.amountSen : r.orders) / regionMax) * 100}%`, background: PALETTE[regions.indexOf(r) % PALETTE.length] }} /></div>
    ) },
    { k: "orders", label: "Orders", phone: "line", cell: (r) => r.orders, say: (r) => `${r.orders} order${r.orders === 1 ? "" : "s"}` },
    { k: "amount", label: "Amount", phone: "main", cell: (r) => fmtSen(r.amountSen) },
    { k: "share", label: "Share", phone: "line", tone: () => "text-ink-secondary", cell: (r) => (regionTotal ? `${Math.round((r.amountSen / regionTotal) * 100)}%` : "—"), say: (r) => (regionTotal ? `${Math.round((r.amountSen / regionTotal) * 100)}% of the total` : null) },
    { k: "average", label: "Average order", phone: "line", cell: (r) => money(r.avgOrderSen), say: (r) => (r.avgOrderSen == null ? null : `${fmtSen(r.avgOrderSen)} an order`) },
  ];
  return (
    <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr] [&>*]:min-w-0">
      <Panel phone="closed" title={region ? `Day by day · ${region}` : "Day by day"} note={best ? `Best day: ${fmtDate(best.date)}, ${fmtSen(best.amountSen)}` : null} how={[
        ...(small ? [] : ["Press a day to keep the figures on this page to that day."]),
        `Average per delivery lorry: the day's KL, Southern and Northern orders whose lorry is known, divided by the lorries that carried them. East Malaysia goes out trip by trip and is not counted.${tot.lorryOrders < tot.orders ? ` The lorry is recorded on ${tot.lorryOrders} of ${tot.orders} delivery orders.` : ""}`,
      ]}
        right={<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {region && <button type="button" className="min-h-[36px] text-[12px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => setRegion(null)}>All regions</button>}
          {day && <button type="button" className="min-h-[36px] text-[12px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => ordersOf(day, region)}>See orders</button>}
          {day && <button type="button" className="min-h-[36px] text-[12px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => setDay(null)}>All days</button>}
          {showMoney && <Toggle value={by} options={[["amount", "By amount"], ["orders", "By orders"]]} onChange={setBy} />}
        </span>}>
        <Columns forecast={null} axes={false} valueLabels={by === "orders"} height={190} stacked={false} format={by === "orders" ? (x) => `${x} orders` : fmtSen} highlight={null}
          labels={days.map((x) => dd(x.date))}
          series={[{ name: amt ? "Delivered amount" : "Orders delivered", color: TONE.good }]}
          values={[days.map((x) => (amt ? x.amountSen : x.orders))]}
          line={amt ? [
            { name: "Average order", color: PALETTE[1]!, values: days.map((x) => x.avgOrderSen), format: fmtSen },
            { name: "Average per delivery lorry", color: PALETTE[2]!, values: days.map((x) => x.perLorrySen), format: fmtSen },
          ] : null} />
        <div className="mt-3">
          <FigureTable rows={shown} figures={withMoney(byDay, showMoney)} rowKey={(x) => x.date} rowAction={null} sort={null} height={340} first={7} empty="Nothing was delivered in this period."
            rowClass={(x) => (day === x.date ? "bg-primary-soft/50" : "")} onRow={(x) => (small ? ordersOf(x.date, region) : setDay(day === x.date ? null : x.date))} />
        </div>
      </Panel>

      <Panel phone="closed" title="By region" note={topRegion ? `Most: ${topRegion.region}, ${fmtSen(topRegion.amountSen)}` : null} how={["The customer's state, grouped as on Delivery Planning.", ...(small ? [] : ["Press a region to keep the whole page to it."])]}>
        <FigureTable rows={regions} figures={withMoney(byRegion, showMoney).filter((f) => showMoney || f.k !== "share")} rowKey={(r) => r.region} rowAction={null} sort={null} empty="Nothing was delivered in this period."
          rowClass={(r) => (region === r.region ? "bg-primary-soft/50" : "")} onRow={(r) => (small ? onDrill(`Delivered · ${r.region}`, (x) => x.region === r.region) : setRegion(region === r.region ? null : r.region))} />
      </Panel>
    </div>
  );
}

export function LorrySection({ lorries, days, recorded, total, region, day, onLorry, showMoney }: { showMoney: boolean; lorries: LorryRow[]; days: LorryDay[]; recorded: number; total: number; region: string | null; day: string | null; onLorry: (plate: string) => void }) {
  const own = lorries.filter((l) => l.internal);
  const ownDays = own.reduce((a, l) => a + l.daysOut, 0);
  const ownTrips = own.reduce((a, l) => a + l.trips, 0);
  const ownOther = own.reduce((a, l) => a + l.otherTrips, 0);
  const scope = [region, day].filter(Boolean).join(" · ");
  const ownPossible = own.reduce((a, l) => a + l.workingDays, 0);
  const byLorry: Array<Figure<LorryRow>> = [
    { k: "lorry", label: "Lorry", left: true, phone: "name", tone: () => "font-semibold", cell: (l) => l.lorry, plain: (l) => <>{l.lorry} <span className="text-[11px] font-normal text-ink-muted">{l.internal ? "own" : "3PL"}</span></> },
    { k: "own", label: " ", left: true, phone: "off", tone: () => "text-[11px] text-ink-muted", cell: (l) => (l.internal ? "own" : "3PL") },
    { k: "deliveryTrips", label: "Delivery trips", phone: "more", cell: (l) => l.daysOut },
    { k: "fairTrips", label: "Fair trips", phone: "more", cell: (l) => l.fairTrips },
    { k: "stockTrips", label: "Stock trips", phone: "more", cell: (l) => l.stockTrips },
    { k: "trips", label: "Total trips", phone: "line", tone: () => "font-semibold", cell: (l) => l.trips, say: (l) => `${l.trips} trip${l.trips === 1 ? "" : "s"}` },
    { k: "used", label: "Days in use", phone: "more", cell: (l) => <>{l.usedDays} of {l.workingDays}{l.downDays > 0 && <span className="ml-1 text-[11px] text-warning-text">{l.downDays} in workshop</span>}</> },
    { k: "capacity", label: "Capacity used", left: true, phone: "main", tone: () => "w-[22%]",
      plain: (l) => <span style={{ color: capacityTone(l.occupancyPct) }}>{l.occupancyPct == null ? "—" : `${l.occupancyPct}%`}</span>,
      cell: (l) => (
        <div className="flex items-center gap-2">
          <div className="h-2 flex-1 rounded-full bg-surface-2"><div className="h-2 rounded-full" style={{ width: `${Math.min(100, l.occupancyPct ?? 0)}%`, background: capacityTone(l.occupancyPct) }} /></div>
          <span className="w-12 text-right text-[12px] font-semibold tabular-nums" style={{ color: capacityTone(l.occupancyPct) }}>{l.occupancyPct == null ? "—" : `${l.occupancyPct}%`}</span>
        </div>
      ) },
    { k: "orders", label: "Orders", phone: "line", cell: (l) => <span title={`${l.doOrders} delivery orders + ${l.serviceOrders} service jobs`}>{l.orders}</span>, say: (l) => (l.orders ? `${l.orders} order${l.orders === 1 ? "" : "s"}` : null) },
    { k: "revenue", label: "Revenue", phone: "line", cell: (l) => fmtSen(l.amountSen), say: (l) => (l.amountSen ? fmtSen(l.amountSen) : null) },
    { k: "perTrip", label: "Per delivery trip", phone: "more", cell: (l) => money(l.perDayOutSen) },
    { k: "perOrder", label: "Per order", phone: "more", cell: (l) => (l.orders ? fmtSen(Math.round(l.amountSen / l.orders)) : "—") },
  ];
  const byLorryDay: Array<Figure<LorryDay>> = [
    { k: "date", label: "Date", left: true, phone: "line", cell: (x) => fmtDate(x.date), say: (x) => fmtDate(x.date) },
    { k: "lorry", label: "Lorry", left: true, phone: "name", cell: (x) => x.lorry },
    { k: "orders", label: "Orders", phone: "line", cell: (x) => x.orders, say: (x) => `${x.orders} order${x.orders === 1 ? "" : "s"}` },
    { k: "revenue", label: "Revenue", phone: "main", cell: (x) => fmtSen(x.amountSen) },
  ];
  return (
    <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr] [&>*]:min-w-0">
      <Panel phone="closed" title={`Lorries${scope ? ` · ${scope}` : ""}`} note={own.length > 0 && ownPossible ? `${Math.round((ownTrips / ownPossible) * 100)}% of our own capacity used` : null} how={[
        "KL, Southern and Northern only.",
        "Delivery trip: a day's delivery or service run; with fewer than 3 orders and service jobs it counts as half. Fair trip: a set-up or dismantle. Stock trip: a supplier pickup or a stock transfer, counted as half.",
        "Capacity used: total trips ÷ the days the lorry could work (workshop days off, Sundays only when it went out). It can pass 100%.",
      ]}>
        {own.length > 0 && (
          <p className="mb-2 text-[12.5px] text-ink-secondary">
            Our own lorries used <b className="text-ink">{ownPossible ? Math.round((ownTrips / ownPossible) * 100) : 0}%</b> of their capacity: <b className="text-ink">{ownDays}</b> delivery trips and
            {" "}<b className="text-ink">{ownOther}</b> other trips in <b className="text-ink">{ownPossible}</b> lorry working days.
          </p>
        )}
        {recorded < total && <p className="mb-2 rounded-md bg-warning-bg px-2.5 py-1.5 text-[12px] text-warning-text">The lorry is recorded on {recorded} of {total} delivery orders in this period, so these figures read low until it is filled in on each delivery order.</p>}
        <FigureTable rows={lorries} figures={withMoney(byLorry, showMoney)} rowKey={(l) => l.lorry} onRow={(l) => onLorry(l.lorry)} rowAction="Show its jobs" sort={null} empty="No lorry is recorded in this period." />
      </Panel>
      <Panel phone="closed" title="Each lorry, each day" how={null}>
        <FigureTable rows={days} figures={withMoney(byLorryDay, showMoney)} rowKey={(x) => `${x.date}-${x.lorry}`} onRow={(x) => onLorry(x.lorry)} rowAction={null} sort={null} height={420} empty="No delivery order in this period has its lorry recorded yet." />
      </Panel>
    </div>
  );
}
