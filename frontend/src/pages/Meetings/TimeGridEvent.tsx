import type { PointerEvent as RPointerEvent, ReactElement } from "react";
import { cn } from "./kit";
import { HOUR, fmtRange, personName, type Meeting, type Person, type Room } from "../../lib/meetings";
import { HOUR_HEIGHT_PX, timeToGridTop } from "./use-time-grid-drag";

type TimeGridEventProps = {
  meeting: Meeting;
  start: number;
  end: number;
  lane: number;
  laneCount: number;
  room: Room | undefined;
  people: Map<string, Person>;
  color: string;
  isResizable: boolean;
  onGrab: (event: RPointerEvent<HTMLElement>, meeting: Meeting, mode: "move" | "resize") => void;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
};

export function StackedTimeRange({ start, end }: { start: number; end: number }): ReactElement {
  const [rangeStart, rangeEnd] = fmtRange(start, end, true).split(" - ");
  return <b className="flex flex-wrap gap-x-1 font-semibold tabular-nums"><span className="whitespace-nowrap">{rangeStart} -</span><span className="whitespace-nowrap">{rangeEnd}</span></b>;
}

export function TimeGridEvent({ meeting, start, end, lane, laneCount, room, people, color, isResizable, onGrab, onOpen }: TimeGridEventProps): ReactElement {
  const blockHeightPx = Math.max(18, ((end - start) / HOUR) * HOUR_HEIGHT_PX);
  const organizer = people.get(meeting.organizer);
  return (
    <div role="button" tabIndex={0} aria-label={`${meeting.title}, ${fmtRange(start, end)}`}
      onPointerDown={(event) => onGrab(event, meeting, "move")}
      onKeyDown={(event) => { if (event.key === "Enter") { const blockRect = event.currentTarget.getBoundingClientRect(); onOpen(meeting, blockRect.right, blockRect.top); } }}
      className={cn("absolute cursor-pointer select-none overflow-hidden rounded-md px-2 py-1.5 text-[12px] leading-4 text-white", blockHeightPx < 34 && "py-0.5", meeting.status === "ended" && "opacity-55", meeting.status === "live" && "ring-2 ring-synced ring-offset-1")}
      style={{ top: timeToGridTop(start) + 2, height: blockHeightPx - 4, left: `calc(${(lane / laneCount) * 100}% + 4px)`, width: `calc(${100 / laneCount}% - 8px)`, background: color, touchAction: "pan-y" }}>
      {blockHeightPx > 34 ? (
        <StackedTimeRange start={start} end={end} />
      ) : (
        <span className="flex gap-1.5 truncate">
          <b className="block shrink-0 font-semibold tabular-nums">{fmtRange(start, end, true)}</b>
          <span className="truncate">{meeting.title || "(No title)"}</span>
        </span>
      )}
      {blockHeightPx > 34 && <span className="block truncate">{meeting.status === "live" ? "Live · " : ""}{meeting.title || "(No title)"}</span>}
      {blockHeightPx > 46 && room && <span className="block truncate">{room.name}</span>}
      {blockHeightPx > 62 && <span className="block truncate opacity-90">{meeting.guest ? `Guest · host ${personName(meeting.organizer, people)}` : [organizer?.company, organizer?.department].filter(Boolean).join(" · ")}</span>}
      {isResizable && (
        <div className="absolute inset-x-0 bottom-0 h-[7px] cursor-ns-resize" onPointerDown={(event) => onGrab(event, meeting, "resize")} />
      )}
    </div>
  );
}

type TimeGridOverflowChipProps = {
  meeting: Meeting;
  start: number;
  extraCount: number;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
};

export function TimeGridOverflowChip({ meeting, start, extraCount, onOpen }: TimeGridOverflowChipProps): ReactElement {
  return (
    <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
      className="absolute h-[22px] rounded-md bg-surface-2 text-center text-[11px] font-semibold text-ink" style={{ top: timeToGridTop(start) + 2, left: "calc(75% + 2px)", width: "calc(25% - 6px)" }}>+{extraCount}</button>
  );
}
