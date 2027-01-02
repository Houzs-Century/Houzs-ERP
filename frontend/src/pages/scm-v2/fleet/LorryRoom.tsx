import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { cn } from "../../../lib/utils";
import { DateField } from "../../../vendor/scm/components/DateField";
import { todayMyt } from "../../../vendor/scm/lib/dates";
import { useUpdateLorry, type LorryRow } from "../../../vendor/scm/lib/lorries-queries";
import { writeFailedAs } from "../../../vendor/scm/lib/mutation-error";
import type { useFleetDayRoom } from "../../../vendor/scm/lib/fleet-day-queries";
import {
  USUAL_MAX_SETS, USUAL_MAX_STOPS, roomStatus, roomText, type LorryRoom, type RoomStatus,
} from "../../../../../shared/src/lib/fleet-day/lorry-room";

const TEXT: Record<RoomStatus, string> = {
  room: "text-[#1f5c43]", full: "text-[#80501c]", over: "text-[color:var(--hz-dk-err,#8a2c2c)]", not_counted: "text-ink-muted", off: "text-ink-muted",
};
const barTone = (used: number, max: number) =>
  used > max ? "bg-err" : max - used <= 1 ? "bg-warning-text" : "bg-primary";

/** The day the room is shown for, kept in the address as ?day= (today when absent). */
export function useRoomDay(): [string, (day: string) => void] {
  const [params, setParams] = useSearchParams();
  const asked = params.get("day") ?? "";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : todayMyt();
  const setDay = (next: string) => setParams((p) => {
    if (!next || next === todayMyt()) p.delete("day"); else p.set("day", next);
    return p;
  }, { replace: true });
  return [day, setDay];
}

/** The day to show room for, and what its read is doing. */
export function RoomDayPicker({ day, onDay, read }: { day: string; onDay: (day: string) => void; read: ReturnType<typeof useFleetDayRoom> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] text-ink">
      <span className="font-semibold">Room on</span>
      <DateField value={day} onChange={(v) => { if (v) onDay(v); }} aria-label="Room on" />
      {day !== todayMyt() && <button type="button" onClick={() => onDay(todayMyt())} className="min-h-[34px] font-semibold text-primary">Today</button>}
      {read.isLoading && <span className="text-ink-muted">Working out the room…</span>}
      {read.isError && (
        <span role="alert" className="text-[color:var(--hz-dk-err,#8a2c2c)]">The room could not be loaded.{" "}
          <button type="button" onClick={() => void read.refetch()} className="min-h-[34px] font-semibold underline">Try again</button></span>
      )}
      {read.data?.someCompaniesHidden && <span className="text-[#80501c]">Only orders of the companies you can see are counted.</span>}
    </div>
  );
}

/** The room line and load bar on a lorry card. */
export function RoomLine({ room }: { room: LorryRoom }) {
  const status = roomStatus(room);
  const fullest = Math.max(room.maxSets ? room.sets / room.maxSets : 0, room.maxStops ? room.stops / room.maxStops : 1);
  return (
    <div className="mt-2">
      <div className={cn("text-[12.5px] font-semibold", TEXT[status])}>{roomText(room)}</div>
      {status !== "off" && status !== "not_counted" && (
        <div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
          <div className={cn("h-full rounded-full", status === "over" ? "bg-err" : status === "full" ? "bg-warning-text" : "bg-primary")} style={{ width: `${Math.min(100, fullest * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

function Meter({ label, used, max }: { label: string; used: number; max: number | null }) {
  return (
    <div>
      <div className="flex justify-between text-[12.5px]"><span>{label}</span><b className="tabular-nums">{max == null ? used : `${used} of ${max}`}</b></div>
      {max != null && (
        <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={used} className="mt-1 h-2 overflow-hidden rounded-full bg-surface-2">
          <div className={cn("h-full rounded-full", barTone(used, max))} style={{ width: `${max === 0 ? 100 : Math.min(100, (used / max) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  const btn = "h-11 w-11 text-[16px] font-semibold text-ink hover:bg-surface-2 disabled:opacity-40";
  return (
    <div className="flex items-center gap-2 text-[12.5px]">
      <span>{label}</span>
      <span className="inline-flex items-center rounded-md border border-border">
        <button type="button" className={btn} aria-label={`${label}, one less`} disabled={value <= 1} onClick={() => onChange(value - 1)}>−</button>
        <output aria-label={label} className="w-10 border-x border-border text-center text-[15px] font-semibold leading-[44px] tabular-nums">{value}</output>
        <button type="button" className={btn} aria-label={`${label}, one more`} onClick={() => onChange(value + 1)}>+</button>
      </span>
    </div>
  );
}

/** One lorry's room that day, with its limits to change. A change is previewed here and saved on the lorry, for every day. */
export function LorryRoomPanel({ lorry, room, onSaved }: { lorry: Pick<LorryRow, "id" | "plate" | "max_sets" | "max_stops">; room: LorryRoom; onSaved?: () => void }) {
  const update = useUpdateLorry();
  const [draft, setDraft] = useState<{ sets: number | null; stops: number | null } | null>(null);
  const shown: LorryRoom = draft
    ? { ...room, maxSets: room.maxSets == null ? null : draft.sets ?? USUAL_MAX_SETS, maxStops: draft.stops ?? USUAL_MAX_STOPS }
    : room;
  const status = roomStatus(shown);
  const notes = [
    room.keptSets > 0 && `${room.keptSets} sets of space are kept for a supplier pickup.`,
    room.jobsWithoutItems > 0 && `${room.jobsWithoutItems} ${room.jobsWithoutItems === 1 ? "job has" : "jobs have"} no item list, so only the stop is counted.`,
  ].filter((n): n is string => !!n);
  const save = () => {
    if (!draft) return;
    update.mutate({ id: lorry.id, ...(room.maxSets == null ? {} : { maxSets: draft.sets }), maxStops: draft.stops }, {
      onSuccess: () => { setDraft(null); onSaved?.(); },
      onError: writeFailedAs(`The limit of ${lorry.plate} was not saved`),
    });
  };
  const plain = "min-h-[44px] rounded-md border border-border px-3 text-[12.5px] font-semibold text-ink";
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div aria-live="polite" className={cn("text-[15px] font-semibold", TEXT[status])}>{roomText(shown)}</div>
        {!draft && <button type="button" className={plain} onClick={() => setDraft({ sets: lorry.max_sets ?? null, stops: lorry.max_stops ?? null })}>Change limit</button>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Meter label="Sets" used={shown.sets} max={shown.maxSets} />
        <Meter label="Stops" used={shown.stops} max={shown.maxStops} />
      </div>
      {notes.map((n) => <p key={n} className="text-[12px] text-ink-muted">{n}</p>)}
      {draft && (
        <div className="space-y-3 border-t border-border-subtle pt-3">
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {room.maxSets != null && <Stepper label="Sets a day" value={draft.sets ?? USUAL_MAX_SETS} onChange={(sets) => setDraft({ ...draft, sets })} />}
            <Stepper label="Stops a day" value={draft.stops ?? USUAL_MAX_STOPS} onChange={(stops) => setDraft({ ...draft, stops })} />
          </div>
          <p className="text-[12px] text-ink-muted">This limit is used for every day. The sets limit is also used when the ERP proposes dates and lorries.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={update.isPending} onClick={save} className="min-h-[44px] rounded-md bg-primary px-4 text-[13px] font-semibold text-white disabled:opacity-50">{update.isPending ? "Saving…" : "Save"}</button>
            <button type="button" disabled={update.isPending} onClick={() => setDraft(null)} className={plain}>Cancel</button>
            {(draft.sets != null || draft.stops != null) && <button type="button" disabled={update.isPending} onClick={() => setDraft({ sets: null, stops: null })} className="min-h-[44px] px-2 text-[12.5px] font-semibold text-primary">Use the usual limit</button>}
          </div>
        </div>
      )}
    </div>
  );
}
