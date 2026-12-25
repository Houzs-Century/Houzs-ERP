import { useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { findFirstFreeStart, roomMaxMinutes, type DayAvailability, type LinkRoom } from "./guest-booking";

export type RoomTimeSelection = {
  room: LinkRoom | null;
  roomId: number | null;
  from: number | null;
  to: number | null;
  maxMin: number;
  setRoomId: (roomId: number | null) => void;
  setFrom: (minute: number | null) => void;
  setTo: (minute: number | null) => void;
  pickRoom: (roomId: number) => void;
  handleBarPointerDown: (roomId: number, event: RPointerEvent<HTMLDivElement>) => void;
  handleBarPointerMove: (event: RPointerEvent<HTMLDivElement>) => void;
  handleBarPointerEnd: () => void;
};

export function useRoomTimeSelection(rooms: LinkRoom[], linkMax: number, availability: DayAvailability): RoomTimeSelection {
  const { open, close, windowOf, busyOf, closedOf } = availability;
  const [roomId, setRoomId] = useState<number | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const drag = useRef<{ el: HTMLDivElement; start: number; rid: number } | null>(null);
  const maxOf = (rid: number | null) => roomMaxMinutes(rooms, linkMax, rid);
  const room = rooms.find((r) => r.id === roomId) ?? null;

  const pickRoom = (rid: number): void => {
    setRoomId(rid);
    if (closedOf(rid)) return;
    const [a0, b0] = windowOf(rid);
    if (from !== null && to !== null && from >= a0 && to <= b0 && to - from <= maxOf(rid) && !busyOf(rid).some(([a, b]) => from < b && a < to)) return;
    const slotStart = findFirstFreeStart(availability, rid, Math.min(60, maxOf(rid)));
    if (slotStart !== null) { setFrom(slotStart); setTo(slotStart + Math.min(60, maxOf(rid))); }
  };

  const minAt = (element: HTMLDivElement, clientX: number): number => {
    const rect = element.getBoundingClientRect();
    const pointerMinute = open + ((clientX - rect.left) / rect.width) * (close - open);
    return Math.max(open, Math.min(close, Math.round(pointerMinute / 15) * 15));
  };
  const handleBarPointerDown = (rid: number, event: RPointerEvent<HTMLDivElement>): void => {
    if (closedOf(rid)) return;
    const [a0, b0] = windowOf(rid);
    if (b0 - a0 < 15) return;
    const busy = busyOf(rid);
    let startMinute = Math.max(a0, minAt(event.currentTarget, event.clientX));
    for (let hit = busy.find(([a, b]) => startMinute >= a && startMinute < b); hit; hit = busy.find(([a, b]) => startMinute >= a && startMinute < b)) startMinute = hit[1];
    if (startMinute > b0 - 15) return;
    drag.current = { el: event.currentTarget, start: startMinute, rid };
    event.currentTarget.setPointerCapture(event.pointerId);
    setRoomId(rid);
    setFrom(startMinute);
    setTo(Math.min(b0, startMinute + Math.min(60, maxOf(rid)), ...busy.map(([bookedStart]) => bookedStart).filter((bookedStart) => bookedStart > startMinute)));
  };
  const handleBarPointerMove = (event: RPointerEvent<HTMLDivElement>): void => {
    const dragState = drag.current;
    if (!dragState) return;
    const [a0, b0] = windowOf(dragState.rid);
    const maxLength = maxOf(dragState.rid);
    const pointerMinute = minAt(dragState.el, event.clientX);
    if (pointerMinute === dragState.start) return;
    let a = Math.max(a0, Math.min(dragState.start, pointerMinute));
    let b = Math.min(b0, Math.max(dragState.start + 15, pointerMinute));
    if (b - a > maxLength) { if (pointerMinute < dragState.start) a = b - maxLength; else b = a + maxLength; }
    setFrom(a);
    setTo(b);
  };
  const handleBarPointerEnd = (): void => { drag.current = null; };

  return { room, roomId, from, to, maxMin: maxOf(roomId), setRoomId, setFrom, setTo, pickRoom, handleBarPointerDown, handleBarPointerMove, handleBarPointerEnd };
}
