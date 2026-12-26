import { useState } from "react";
import { fmtSen, todayMY } from "../../../../shared/src/vendor/shared/format";
import { formatDate, formatDateTime } from "../../lib/utils";
import { TRIP_EVENT_LABEL, TRIP_JOB_LABEL } from "../../vendor/shared/hr-trip-pay";
import { Pill, ghostBtn } from "../pos-admin/posAdminUi";
import type { TripChange, TripRowOut } from "./hrApi";

const FIELD: Record<TripChange["field"], string> = {
  trip_date: "Date",
  doc_no: "Doc No.",
  transfer_to: "Transfer To",
  ref_no: "Ref No.",
  job_type: "Job type",
  event_type: "Event type",
  local_total_sen: "Local Total",
  state: "State",
  postcode: "Postcode",
  lorry_plate: "Lorry",
  driver_1_name: "Driver",
  driver_2_name: "Driver 2",
  helper_1_name: "Helper 1",
  helper_2_name: "Helper 2",
  driver_1_employee_id: "Driver",
  driver_2_employee_id: "Driver 2",
  helper_1_employee_id: "Helper 1",
  helper_2_employee_id: "Helper 2",
  trip_ref: "Lorry run",
  venue_key: "Project",
};

const labelIn = (labels: Record<string, string>, v: string) => (v in labels ? labels[v] : v);

function valueText(field: TripChange["field"], v: string | number | null): string {
  if (v == null || v === "") return "blank";
  if (field === "local_total_sen") return fmtSen(Number(v));
  if (field === "trip_date") return formatDate(String(v));
  if (field === "job_type") return labelIn(TRIP_JOB_LABEL, String(v));
  if (field === "event_type") return labelIn(TRIP_EVENT_LABEL, String(v));
  return String(v);
}

/** "State: Johor -> Selangor". A link has no value HR could read, so it says what moved. */
export function changeText(c: TripChange): string {
  if (c.field.endsWith("_employee_id")) return `${FIELD[c.field]}: matched to a different employee record`;
  if (c.field === "trip_ref" || c.field === "venue_key") return `${FIELD[c.field]}: moved to another one`;
  return `${FIELD[c.field]}: ${valueText(c.field, c.from)} -> ${valueText(c.field, c.to)}`;
}

/** The newest thing Planning changed on a row HR has not ticked since. */
export const unseenChange = (r: TripRowOut) => (r.checkedAt == null ? r.changes.find((c) => c.kind === "APPLIED" || c.kind === "BACK") : undefined);

const noState = (r: TripRowOut) => !r.state.trim() && r.jobType !== "NONE";
const SEATS = ["driver1", "driver2", "helper1", "helper2"] as const;
const redNames = (r: TripRowOut) => SEATS.filter((s) => r.matched[s] === null).map((s) => r[s].name || "(no name)");

const outWithNoCrew = (r: TripRowOut) => r.tripDate <= todayMY() && SEATS.every((s) => !r[s].name && r[s].employeeId == null);

/** A trip run only by people who are not in Employee Master pays nobody, so the page
 *  keeps it out of its lists (owner 2026-12-25). A trip with no crew yet is not one. */
export const notInHr = (r: TripRowOut) => redNames(r).length > 0 && SEATS.every((s) => r.matched[s] == null);

/** "OWEN (2), RAHIM (1)": the names in red on these rows, with how many rows each is on. */
export function redNamesText(rows: readonly TripRowOut[]): string {
  const n = new Map<string, number>();
  for (const name of rows.flatMap(redNames)) n.set(name, (n.get(name) ?? 0) + 1);
  return [...n].sort(([a], [b]) => a.localeCompare(b)).map(([name, k]) => `${name} (${k})`).join(", ");
}

export type TripFilter = "all" | "problems" | "crew" | "outside" | "differs" | "updated" | "gone" | "names" | "state" | "unchecked";
export const TRIP_FILTERS: readonly { value: Exclude<TripFilter, "all" | "problems">; label: string; hint: string; test: (r: TripRowOut) => boolean }[] = [
  {
    value: "differs",
    label: "Planning differs",
    hint: "HR edited these rows and Delivery Planning says something else. The row pays what HR typed until you choose: Use Planning takes Planning's version, Keep mine keeps the row and asks again only if Planning changes once more.",
    test: (r) => r.planning.status === "DIFFERS",
  },
  {
    value: "updated",
    label: "Updated by Planning",
    hint: "Delivery Planning changed these stops and the rows followed. Check the new values, then tick the row.",
    test: (r) => r.planning.status !== "DIFFERS" && r.planning.status !== "GONE" && unseenChange(r) != null,
  },
  {
    value: "gone",
    label: "Gone from Planning",
    hint: "The stop was cancelled or removed in Delivery Planning. These rows still count: remove each one that did not happen, and tick the ones that did.",
    test: (r) => r.planning.status === "GONE" && r.checkedAt == null,
  },
  {
    value: "names",
    label: "Unknown name",
    hint: "Nobody in Employee Master goes by the names in red, so they earn nothing yet. Type each under Trip sheet names on the person in Employee Master.",
    test: (r) => redNames(r).length > 0,
  },
  {
    value: "state",
    label: "No state",
    hint: "No outstation or transport allowance is worked out without a state. An order scheduled before its DO was issued has none: edit the row and fill it in.",
    test: noState,
  },
  {
    value: "crew",
    label: "No crew",
    hint: "These trips have been out with no driver or helper on them, so they pay nobody. Edit the row and fill in the crew.",
    test: outWithNoCrew,
  },
  { value: "unchecked", label: "Not checked", hint: "Rows HR has not ticked yet. A tick clears itself when Delivery Planning changes the stop.", test: (r) => r.checkedAt == null },
  {
    value: "outside",
    label: "Not in HR",
    hint: "Nobody on these trips is in Employee Master, so they pay nobody and are left out of the other lists. If one is our own staff, add the name under Trip sheet names on the person in Employee Master.",
    test: notInHr,
  },
];

const PROBLEMS = TRIP_FILTERS.filter((x) => x.value !== "unchecked" && x.value !== "outside");

/** Why a row needs HR ("Unknown name, No state"), or "" when nothing does. The Trips tab opens on these (owner 2026-12-26). */
export const problemText = (r: TripRowOut): string => PROBLEMS.filter((x) => x.test(r)).map((x) => x.label).join(", ");

export function planningText(r: TripRowOut): string {
  const { status, differs } = r.planning;
  if (status === "DIFFERS") return `Planning differs. ${differs.map(changeText).join("; ")}`;
  if (status === "GONE") return "Gone from Planning";
  const ch = unseenChange(r);
  if (ch) return ch.kind === "BACK" ? "Back in Planning" : `Updated by Planning. ${ch.changes.map(changeText).join("; ")}`;
  return { KEPT: "HR's version", SAME: "Same as Planning", UNREAD: "Not compared yet", NONE: "" }[status];
}

type Choose = (r: TripRowOut, use: "planning" | "mine") => void;

function Changes({ items }: { items: TripChange[] }) {
  return (
    <ul className="text-[11px] text-ink-secondary">
      {items.map((c) => (
        <li key={c.field}>{changeText(c)}</li>
      ))}
    </ul>
  );
}

function Choice({ r, busy, choose }: { r: TripRowOut; busy: boolean; choose: Choose }) {
  return (
    <span className="flex gap-1.5">
      <button type="button" className={ghostBtn} disabled={busy} onClick={() => choose(r, "planning")}>
        Use Planning
      </button>
      {r.planning.status === "DIFFERS" && (
        <button type="button" className={ghostBtn} disabled={busy} onClick={() => choose(r, "mine")}>
          Keep mine
        </button>
      )}
    </span>
  );
}

const inline = (items: TripChange[]) => (items.length ? `${changeText(items[0])}${items.length > 1 ? ` (+${items.length - 1} more)` : ""}` : "");

export function PlanningCell({ r, canEdit, busy, choose, open }: { r: TripRowOut; canEdit: boolean; busy: boolean; choose: Choose; open: (r: TripRowOut) => void }) {
  const { status, differs } = r.planning;
  if (status === "NONE") return null;
  if (status === "GONE") return <Pill tone={r.checkedAt ? "muted" : "bad"}>Gone from Planning</Pill>;
  const ch = status === "DIFFERS" ? undefined : unseenChange(r);
  if (status !== "DIFFERS" && !ch) return <span className="whitespace-nowrap text-[11px] text-ink-muted">{planningText(r)}</span>;
  const text = inline(ch ? ch.changes : differs);
  const title = `${ch ? `${formatDateTime(ch.at)}\n` : ""}${(ch ? ch.changes : differs).map(changeText).join("\n")}`;
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap" title={title}>
      {ch ? <Pill tone="info">{ch.kind === "BACK" ? "Back in Planning" : "Updated"}</Pill> : <Pill tone="warn">Differs</Pill>}
      {canEdit ? (
        <button type="button" className="max-w-[280px] truncate text-left text-[11px] text-ink-secondary hover:text-accent hover:underline" onClick={() => open(r)}>
          {text || "See the row"}
        </button>
      ) : (
        <span className="max-w-[280px] truncate text-[11px] text-ink-secondary">{text}</span>
      )}
      {!ch && canEdit && <Choice r={r} busy={busy} choose={choose} />}
    </span>
  );
}

export function CheckCell({ r, canEdit, busy, check }: { r: TripRowOut; canEdit: boolean; busy: boolean; check: (rows: TripRowOut[], checked: boolean) => void }) {
  const blocked = r.planning.status === "DIFFERS" && r.checkedAt == null;
  const by = r.checkedAt ? `Checked ${formatDateTime(r.checkedAt)}${r.checkedBy ? ` by ${r.checkedBy}` : ""}` : blocked ? "Choose Planning's version or yours first" : "Tick when this row is right";
  return (
    <label className="inline-flex items-center gap-1.5" title={by}>
      <input type="checkbox" className="h-4 w-4 accent-current" checked={r.checkedAt != null} disabled={!canEdit || busy || blocked} aria-label={`Checked ${r.docNo || formatDate(r.tripDate)}`} onChange={(e) => check([r], e.target.checked)} />
    </label>
  );
}

const KIND: Record<TripRowOut["changes"][number]["kind"], string> = {
  APPLIED: "Planning changed it; the row followed",
  HELD: "Planning changed it; HR's version was kept",
  GONE: "Gone from Planning",
  BACK: "Back in Planning",
};

/** The row drawer's Delivery Planning part: how the row stands and everything Planning changed on it. */
export function PlanningSection({ r, canEdit, busy, choose }: { r: TripRowOut; canEdit: boolean; busy: boolean; choose: Choose }) {
  const [all, setAll] = useState(false);
  if (r.planning.status === "NONE") return null;
  const shown = all ? r.changes : r.changes.slice(0, 5);
  return (
    <section className="space-y-2 border-b border-border px-3 pb-3 pt-3">
      <h3 className="text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">Delivery Planning</h3>
      <div className="text-[12px] font-semibold text-ink">{{ SAME: "Same as Planning", KEPT: "HR's version; Planning says:", DIFFERS: "Planning differs:", GONE: "Gone from Planning", UNREAD: "Not compared yet" }[r.planning.status]}</div>
      {r.planning.differs.length > 0 && <Changes items={r.planning.differs} />}
      {canEdit && r.planning.differs.length > 0 && <Choice r={r} busy={busy} choose={choose} />}
      {shown.map((c) => (
        <div key={`${c.at}-${c.kind}`} className="border-l-2 border-border pl-2">
          <div className="text-[11px] text-ink-muted">
            {formatDateTime(c.at)} · {KIND[c.kind]}
          </div>
          <Changes items={c.changes} />
        </div>
      ))}
      {!r.changes.length && <div className="text-[11px] text-ink-muted">No change from Planning recorded since this history began.</div>}
      {!all && r.changes.length > shown.length && (
        <button type="button" className={ghostBtn} onClick={() => setAll(true)}>
          Show all {r.changes.length}
        </button>
      )}
    </section>
  );
}
