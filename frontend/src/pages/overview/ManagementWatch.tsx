// The home page's management watchlist (owner, 2026-10-17: the overviews exist
// so management can see where the business has a problem). Every module's
// overview contributes what it found; the list ranks them, says why each
// matters, and opens the page that shows the detail. A module the viewer cannot
// read contributes nothing (its data is null).
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { fmtSen } from "../../../../shared/src/vendor/shared/format";
import { formatCurrency } from "../../lib/utils";
import { TONE } from "../../components/scm-v2/Charts";
import { Panel } from "../../components/scm-v2/OverviewKit";
import { useSmallViewport } from "../../hooks/useSmallViewport";

export interface WatchInputs {
  logistic: {
    doNotClosed: { count: number; amountSen: number; over30: number };
    doNoCost: { count: number; amountSen: number };
    soNoProcessing?: { count: number; oldestDays: number };
    deliveredOwingOver30: { count: number; balanceSen: number; oldestDays: number };
  } | null;
  procurement: {
    asOf: string;
    total: { open: { lines: number; late: number; lateSen: number; buckets: { late5: { lines: number; sen: number } } }; due: { sen: number; openSen: number } };
    byCategory: Array<{ key: string; ordering: { canOrderLaterDays: number | null } }>;
    deadStock: { deadSen: number; deadSkus: number; totalSen: number };
  } | null;
  service: { active_count: number; breach_count: number } | null;
  projectGaps: {
    ended: number;
    noSales: { count: number; soSen: number; costBooked: number };
    noCogs: { count: number; salesAffected: number };
    noCommission: { count: number; salesAffected: number };
  } | null;
}

type Level = "bad" | "warn";
interface Item { level: Level; title: string; figure: string; why: string; to: string }

// Money reads like AutoCount everywhere: "RM 15,000.00" (owner 2026-09-15).
const rm = fmtSen;
const rmRinggit = formatCurrency;
const andMoney = (sen: number | undefined) => (sen == null ? "" : ` · ${rm(sen)}`);
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const category = (key: string) => key.charAt(0) + key.slice(1).toLowerCase();

const EVENTS = "/projects?view=finances";
const DELIVERIES = "/scm/logistic-overview";
const PURCHASING = "/scm/procurement-overview";
const STOCK = "/scm/procurement-overview?tab=stock";

export function watchItems(w: WatchInputs): Item[] {
  const out: Item[] = [];
  const g = w.projectGaps;
  if (g && g.noSales.count > 0) out.push({ level: "bad", title: "Finished events with no sales", figure: `${g.noSales.count} of ${g.ended} events · ${rm(g.noSales.soSen)} in Sales Orders`, why: "Their rental and setup are counted but not their sales, so profit by brand, organizer and venue reads far too low.", to: EVENTS });
  const l = w.logistic;
  if (l && l.doNotClosed.count > 0) out.push({ level: l.doNotClosed.over30 > 0 ? "bad" : "warn", title: "Delivery orders loaded but never closed", figure: `${many(l.doNotClosed.count, "delivery order", "delivery orders")}${andMoney(l.doNotClosed.amountSen)}${l.doNotClosed.over30 > 0 ? ` · ${l.doNotClosed.over30} over 30 days` : ""}`, why: "Nobody recorded that the goods arrived, so the order does not count as delivered and what the customer owes is not chased.", to: DELIVERIES });
  if (l && l.deliveredOwingOver30.count > 0) out.push({ level: "bad", title: "Delivered, still owing after 30 days", figure: `${many(l.deliveredOwingOver30.count, "order", "orders")}${andMoney(l.deliveredOwingOver30.balanceSen)} · oldest ${l.deliveredOwingOver30.oldestDays} days`, why: "The customer has the goods and we do not have the money.", to: DELIVERIES });
  if (l?.soNoProcessing && l.soNoProcessing.count > 0) out.push({ level: "bad", title: "Confirmed orders never released for ordering", figure: `${many(l.soNoProcessing.count, "order", "orders")} · oldest ${l.soNoProcessing.oldestDays} days`, why: "They have no processing date, so purchasing never orders the goods. Set the date, or close the order.", to: "/scm/sales-orders" });
  const s = w.service;
  if (s && s.breach_count > 0) out.push({ level: "bad", title: "Service cases standing too long", figure: `${s.breach_count} of ${s.active_count} open cases`, why: "They are at one stage longer than that stage may take, and the customer waits.", to: "/assr?view=metrics" });
  const p = w.procurement;
  if (p && p.total.open.late > 0) out.push({ level: p.total.open.buckets.late5.lines > 0 ? "bad" : "warn", title: "Purchase order lines past their date", figure: `${many(p.total.open.late, "line", "lines")} · ${rm(p.total.open.lateSen)}${p.total.open.buckets.late5.lines > 0 ? ` · ${p.total.open.buckets.late5.lines} of them 5+ days late` : ""}`, why: "Customer deliveries that wait for these goods will be late unless the supplier is chased.", to: PURCHASING });
  if (p && p.deadStock.deadSen > 0) out.push({ level: "warn", title: "Stock no open order needs", figure: `${many(p.deadStock.deadSkus, "item", "items")} · ${rm(p.deadStock.deadSen)}`, why: "Money standing in the warehouse. Sell it before ordering more of the same.", to: STOCK });
  if (g && g.noCogs.count > 0) out.push({ level: "warn", title: "Events with sales but no cost of goods", figure: `${many(g.noCogs.count, "event", "events")} · ${rmRinggit(g.noCogs.salesAffected)} sales`, why: "Their gross profit reads too high by the whole cost of the goods sold.", to: EVENTS });
  if (l && l.doNoCost.count > 0) out.push({ level: "warn", title: "Delivery orders with no cost", figure: `${many(l.doNoCost.count, "delivery order", "delivery orders")}${andMoney(l.doNoCost.amountSen)} · last 90 days`, why: "Their profit reads too high because the cost is missing.", to: DELIVERIES });
  if (g && g.noCommission.count > 0) out.push({ level: "warn", title: "Events with sales but no commission", figure: `${many(g.noCommission.count, "event", "events")} · ${rmRinggit(g.noCommission.salesAffected)} sales`, why: "Their net profit reads too high until the commission is entered.", to: EVENTS });
  const later = p?.byCategory.filter((c) => (c.ordering.canOrderLaterDays ?? 0) >= 3) ?? [];
  if (later.length > 0) out.push({ level: "warn", title: "We order earlier than we need to", figure: later.map((c) => `${category(c.key)} ${c.ordering.canOrderLaterDays} days later`).join(" · "), why: "Goods arrive well before the customer needs them. Ordered later, 8 in 10 lines would still come in time.", to: PURCHASING });
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === "bad" ? -1 : 1));
}

/** `stamp`: when the overviews behind the list computed their figures, and a Refresh (they are kept up to 2 h).
 *  `failed`: the parts that could not be checked, so an empty list never reads as "all is well". */
export function ManagementWatch({ inputs, loading, failed, onRetry, stamp }: { inputs: WatchInputs; loading: boolean; failed: readonly string[]; onRetry: () => void; stamp: ReactNode }) {
  const navigate = useNavigate();
  const small = useSmallViewport();
  const items = watchItems(inputs);
  const bad = items.filter((i) => i.level === "bad").length;
  const counted = [bad ? `${bad} urgent` : "", items.length - bad ? `${items.length - bad} to fix` : ""].filter(Boolean).join(" · ");
  return (
    <Panel phone="open" title="Where the business needs attention" note={loading ? "Checking…" : counted || null} how={null} right={stamp}>
      {failed.length > 0 && (
        <p role="alert" className="mb-2 text-[13px] text-err">
          Could not check: {failed.join(", ")}.<button type="button" onClick={onRetry} className="ml-2 min-h-[40px] font-semibold text-primary underline sm:min-h-0">Try again</button>
        </p>
      )}
      {!loading && items.length === 0 && failed.length === 0 && <p className="py-3 text-[13px] text-ink-secondary">Nothing to put right today.</p>}
      <ul className="grid gap-2">
        {items.map((it) => (
          <li key={it.title}>
            <button type="button" onClick={() => navigate(it.to)}
              className="group flex h-full min-h-[52px] w-full gap-3 rounded-lg border border-border px-3 py-2.5 text-left hover:border-primary/40">
              <span aria-hidden className="w-1 shrink-0 self-stretch rounded-full" style={{ background: TONE[it.level] }} />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-semibold text-ink group-hover:text-primary sm:text-[13px]">{it.title}</span>
                <span className="block text-[13px] font-medium tabular-nums sm:text-[12.5px]" style={{ color: TONE[it.level] }}>{it.figure}</span>
                {!small && <span className="mt-0.5 block text-[12px] leading-snug text-ink-secondary">{it.why}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
