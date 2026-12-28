import { useState, type ReactElement } from "react";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { cn } from "../lib/utils";
import { plainText } from "./aiApprovalWords";

/** One sales order of a scheduler's sitting (backend services/mcp-sitting.ts): what changes, and how it went. */
export type SittingOrder = {
  order: string;
  customer: string;
  date?: { before: string; after: string };
  customerDate?: string;
  status?: { before: string; after: string };
  state: "waiting" | "done" | "part" | "failed" | "check";
  text: string;
};

export const ORDER_STATE: Record<SittingOrder["state"], { text: string; cls: string }> = {
  waiting: { text: "Not run yet", cls: "text-ink-muted" },
  done: { text: "Done", cls: "text-synced" },
  part: { text: "Part done", cls: "text-err" },
  failed: { text: "Not changed", cls: "text-err" },
  check: { text: "Check in the ERP", cls: "text-err" },
};

/** A date as the ERP shows it, or "(empty)". */
export const dateText = (v: string): string => (v ? fmtDate(v) : "(empty)");

const ran = (orders: readonly SittingOrder[]): boolean => orders.some((o) => o.state !== "waiting");

/** "85 orders", then "82 of 85 orders changed in full, 3 to look at" once it ran. */
export function ordersLine(orders: readonly SittingOrder[]): string {
  const all = `${orders.length} order${orders.length === 1 ? "" : "s"}`;
  if (!ran(orders)) return all;
  const done = orders.filter((o) => o.state === "done").length;
  const waiting = orders.filter((o) => o.state === "waiting").length;
  const look = orders.length - done - waiting;
  return [`${done} of ${all} changed in full`, look && `${look} to look at`, waiting && `${waiting} not run yet`].filter(Boolean).join(", ");
}

function Change({ label, before, after, note }: { label: string; before: string; after: string; note?: string }): ReactElement {
  return (
    <p className="min-w-0 break-words text-ink-secondary">
      {label}: <span className="text-ink-muted">{before}</span>
      {note && <span className="text-ink-muted"> ({note})</span>} {"\u2192"} <span className="font-semibold text-ink">{after}</span>
    </p>
  );
}

/** Every order of a sitting with its before and after, none folded away; once it ran, the ones to look at come first (owner 2026-12-25). */
export function ApprovalOrders({ orders }: { orders: readonly SittingOrder[] }): ReactElement {
  const [problemsOnly, setProblemsOnly] = useState(false);
  const over = ran(orders);
  const numbered = orders.map((o, i) => ({ o, no: i + 1 }));
  const look = numbered.filter(({ o }) => o.state !== "done");
  const shown = !over ? numbered : problemsOnly ? look : [...look, ...numbered.filter(({ o }) => o.state === "done")];
  return (
    <div className="space-y-2">
      {over && look.length > 0 && look.length < orders.length && (
        <label className="inline-flex items-center gap-2 text-xs text-ink">
          <input type="checkbox" className="accent-accent" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
          Show only the {look.length} not done
        </label>
      )}
      <ul className="divide-y divide-border border-y border-border text-xs">
        {shown.map(({ o, no }) => (
          <li key={o.order} className="grid grid-cols-1 gap-x-4 gap-y-0.5 py-2 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.3fr)]">
            <div className="flex min-w-0 items-baseline justify-between gap-2 md:justify-start">
              <p className="min-w-0 break-words text-ink">
                <span className="text-ink-muted">{no}.</span> <span className="font-semibold">{o.order}</span> {o.customer}
              </p>
              {over && <span className={cn("shrink-0 font-semibold", ORDER_STATE[o.state].cls)}>{ORDER_STATE[o.state].text}</span>}
            </div>
            <div className="min-w-0">{o.date && <Change label="Delivery date" before={dateText(o.date.before || o.customerDate || "")} note={o.customerDate ? "the customer's date" : undefined} after={dateText(o.date.after)} />}</div>
            <div className="min-w-0">{o.status && <Change label="Message status" before={o.status.before || "(empty)"} after={o.status.after} />}</div>
            {o.text && o.state !== "done" && <p className={cn("min-w-0 break-words md:col-span-3", o.state === "waiting" ? "text-ink-muted" : "text-err")}>{plainText(o.text)}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
