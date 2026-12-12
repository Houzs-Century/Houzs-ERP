import { useState } from "react";
import { cn } from "./kit";
import { type Meeting, type Person, type Room } from "../../lib/meetings";
import { TimeGrid, buildRoomColumns } from "./MeetingsCalendar";

type RoomWeekProps = {
  meetings: Meeting[];
  rooms: Room[];
  people: Map<string, Person>;
  colorOf: (meeting: Meeting) => string;
  now: number;
  days: number[];
  me: string;
  canChange: (meeting: Meeting) => boolean;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
  onCreate: (start: number, end: number, roomId: number | null) => void;
  onMove: (meeting: Meeting, start: number, end: number) => void;
};

export function RoomWeek(props: RoomWeekProps) {
  const roomChips = buildRoomColumns(props.rooms, props.meetings, props.days);
  const [pickedRoomId, setPickedRoomId] = useState<number | null | undefined>(undefined);
  const shownRoom = roomChips.find((room) => room.id === pickedRoomId) ?? roomChips.at(0);
  if (!shownRoom) return <p className="px-4 py-10 text-center text-ink-muted">No rooms yet. Someone with Manage meeting rooms adds them under Rooms.</p>;
  const roomMeetings = props.meetings.filter((meeting) => (meeting.roomId ?? null) === shownRoom.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div role="tablist" aria-label="Room" className="flex gap-2 overflow-x-auto border-b border-border px-4 py-2.5 md:px-6">
        {roomChips.map((room) => {
          const isPicked = room.id === shownRoom.id;
          return (
            <button key={room.id ?? "online"} type="button" role="tab" aria-selected={isPicked} onClick={() => setPickedRoomId(room.id)}
              className={cn("inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium transition-colors", isPicked ? "border-transparent bg-primary-soft text-primary-ink" : "border-border text-ink-secondary hover:bg-surface-2")}>
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: room.color }} />
              {room.name}
            </button>
          );
        })}
      </div>
      <TimeGrid meetings={roomMeetings} rooms={[]} people={props.people} colorOf={props.colorOf} now={props.now} onOpen={props.onOpen}
        days={props.days} me={props.me} canChange={props.canChange}
        onCreate={(start, end) => props.onCreate(start, end, shownRoom.id)}
        onMove={(meeting, start, end) => props.onMove(meeting, start, end)} />
    </div>
  );
}
