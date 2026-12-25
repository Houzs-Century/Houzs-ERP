import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as RPointerEvent } from "react";
import { GRID_FROM, GRID_TO, HOUR, MIN, addDays, atHour, dragRangeToSlot, minutesOfDay, ms, snapMinutes, startOfDay, type Meeting } from "../../lib/meetings";

export const HOUR_HEIGHT_PX = 56;
const TAP_SLOP_PX = 10;
const DRAG_SLOP_PX = 5;
const OPEN_SLOP_PX = 8;
const HOVER_SLOT_MINUTES = 30;
const MIN_DRAG_MINUTES = 15;

export const timeToGridTop = (timestamp: number): number => ((minutesOfDay(timestamp) - GRID_FROM * 60) / 60) * HOUR_HEIGHT_PX;

export type TimeGridDrag =
  | { type: "new"; dayIndex: number; startMinute: number; endMinute: number }
  | { type: "move"; id: number; start: number; end: number; columnIndex: number }
  | null;
export type HoverSlot = { dayIndex: number; minute: number } | null;

type UseTimeGridDragParams = {
  days: number[];
  meetings: Meeting[];
  columnRoomIds?: (number | null)[];
  now: number;
  canChange: (meeting: Meeting) => boolean;
  onCreate: (start: number, end: number, roomId?: number | null) => void;
  onMove: (meeting: Meeting, start: number, end: number, roomId?: number | null) => void;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
};

type UseTimeGridDragResult = {
  drag: TimeGridDrag;
  hoverSlot: HoverSlot;
  quickBookSlot: (dayIndex: number, minute: number) => { start: number; end: number };
  columnRefs: MutableRefObject<(HTMLDivElement | null)[]>;
  clearHover: () => void;
  trackHover: (event: RPointerEvent<HTMLDivElement>, dayIndex: number) => void;
  startCreateDrag: (event: RPointerEvent<HTMLDivElement>, dayIndex: number) => void;
  startMeetingDrag: (event: RPointerEvent<HTMLElement>, meeting: Meeting, mode: "move" | "resize") => void;
};

const snappedMinuteAt = (column: HTMLElement, clientY: number): number =>
  snapMinutes(GRID_FROM * 60 + ((clientY - column.getBoundingClientRect().top) / HOUR_HEIGHT_PX) * 60);

function slotMinuteAt(column: HTMLElement, clientY: number): number {
  const rawMinute = GRID_FROM * 60 + ((clientY - column.getBoundingClientRect().top) / HOUR_HEIGHT_PX) * 60;
  return Math.min(Math.max(GRID_FROM * 60, Math.floor(rawMinute / HOVER_SLOT_MINUTES) * HOVER_SLOT_MINUTES), GRID_TO * 60 - 60);
}

export function useTimeGridDrag({ days, meetings, columnRoomIds, now, canChange, onCreate, onMove, onOpen }: UseTimeGridDragParams): UseTimeGridDragResult {
  const columnRefs = useRef<(HTMLDivElement | null)[]>([]);
  const removeActiveListeners = useRef<(() => void) | null>(null);
  const [drag, setDrag] = useState<TimeGridDrag>(null);
  const [hoverSlot, setHoverSlot] = useState<HoverSlot>(null);
  useEffect(() => () => removeActiveListeners.current?.(), []);

  const isPastSlot = (dayIndex: number, minute: number): boolean => atHour(days[dayIndex], 0) + (minute + HOVER_SLOT_MINUTES) * MIN <= now;
  const columnIndexAt = (clientX: number): number => columnRefs.current.findIndex((column) => {
    if (!column) return false;
    const rect = column.getBoundingClientRect();
    return clientX >= rect.left && clientX < rect.right;
  });
  const quickBookSlot = (dayIndex: number, minute: number): { start: number; end: number } => {
    const slotStart = atHour(days[dayIndex], 0) + minute * MIN;
    const columnMeetings = columnRoomIds ? meetings.filter((meeting) => (meeting.roomId ?? null) === columnRoomIds[dayIndex]) : meetings;
    const start = columnMeetings.reduce((latest, meeting) => (ms(meeting.start) <= slotStart && ms(meeting.end) > latest ? ms(meeting.end) : latest), slotStart);
    const end = columnMeetings.reduce((earliest, meeting) => { const meetingStart = ms(meeting.start); return meetingStart > start && meetingStart < earliest ? meetingStart : earliest; }, start + HOUR);
    return { start, end };
  };
  const clearHover = (): void => setHoverSlot(null);
  const trackHover = (event: RPointerEvent<HTMLDivElement>, dayIndex: number): void => {
    const minute = slotMinuteAt(event.currentTarget, event.clientY);
    if (event.pointerType !== "mouse" || drag || event.target !== event.currentTarget || isPastSlot(dayIndex, minute)) { if (hoverSlot) setHoverSlot(null); return; }
    if (hoverSlot?.dayIndex !== dayIndex || hoverSlot.minute !== minute) setHoverSlot({ dayIndex, minute });
  };

  const listenUntilRelease = (handlePointerMove: ((moveEvent: PointerEvent) => void) | null, handleRelease: (upEvent: PointerEvent) => void): void => {
    removeActiveListeners.current?.();
    const handlePointerUp = (upEvent: PointerEvent): void => { stopListening(); handleRelease(upEvent); };
    const handlePointerCancel = (): void => { stopListening(); setDrag(null); };
    function stopListening(): void {
      if (handlePointerMove) window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      removeActiveListeners.current = null;
    }
    if (handlePointerMove) window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
    removeActiveListeners.current = stopListening;
  };

  const startCreateDrag = (event: RPointerEvent<HTMLDivElement>, dayIndex: number): void => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    if (isPastSlot(dayIndex, slotMinuteAt(event.currentTarget, event.clientY))) return;
    const column = event.currentTarget;
    const startY = event.clientY;
    const columnRoomId = columnRoomIds?.[dayIndex];
    const bookTappedHour = (): void => { const slot = quickBookSlot(dayIndex, slotMinuteAt(column, startY)); onCreate(slot.start, slot.end, columnRoomId); };
    if (event.pointerType === "touch") {
      listenUntilRelease(null, (upEvent) => { if (Math.abs(upEvent.clientY - startY) < TAP_SLOP_PX) bookTappedHour(); });
      return;
    }
    event.preventDefault();
    setHoverSlot(null);
    const range = { type: "new" as const, dayIndex, startMinute: snappedMinuteAt(column, startY), endMinute: snappedMinuteAt(column, startY) + HOVER_SLOT_MINUTES };
    let didDrag = false;
    listenUntilRelease((moveEvent) => {
      if (!didDrag && Math.abs(moveEvent.clientY - startY) < DRAG_SLOP_PX) return;
      didDrag = true;
      range.endMinute = Math.max(range.startMinute + MIN_DRAG_MINUTES, snappedMinuteAt(column, moveEvent.clientY));
      setDrag({ ...range });
    }, () => {
      setDrag(null);
      if (!didDrag) { bookTappedHour(); return; }
      const slot = dragRangeToSlot(days[range.dayIndex], range.startMinute, range.endMinute);
      onCreate(slot.start, slot.end, columnRoomId);
    });
  };

  const startMeetingDrag = (event: RPointerEvent<HTMLElement>, meeting: Meeting, mode: "move" | "resize"): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const distanceFromStart = (pointer: PointerEvent): number => Math.abs(pointer.clientY - startY) + Math.abs(pointer.clientX - startX);
    const isMovable = canChange(meeting) && !meeting.guest && meeting.status !== "ended";
    if (event.pointerType === "touch" || !isMovable) {
      listenUntilRelease(null, (upEvent) => { if (distanceFromStart(upEvent) < OPEN_SLOP_PX) onOpen(meeting, upEvent.clientX, upEvent.clientY); });
      return;
    }
    event.preventDefault();
    const originalStart = ms(meeting.start);
    const originalEnd = ms(meeting.end);
    const originalColumnIndex = columnRoomIds ? columnRoomIds.indexOf(meeting.roomId ?? null) : days.findIndex((day) => day === startOfDay(originalStart));
    const span = { start: originalStart, end: originalEnd, columnIndex: originalColumnIndex };
    let didMove = false;
    listenUntilRelease((moveEvent) => {
      if (!didMove && distanceFromStart(moveEvent) < DRAG_SLOP_PX) return;
      didMove = true;
      const deltaMinutes = snapMinutes(((moveEvent.clientY - startY) / HOUR_HEIGHT_PX) * 60);
      if (mode === "move") {
        const pointerColumnIndex = columnIndexAt(moveEvent.clientX);
        span.columnIndex = pointerColumnIndex >= 0 && originalColumnIndex >= 0 ? pointerColumnIndex : originalColumnIndex;
        const dayOffset = columnRoomIds ? 0 : span.columnIndex - originalColumnIndex;
        span.start = addDays(originalStart, dayOffset) + deltaMinutes * MIN;
        span.end = addDays(originalEnd, dayOffset) + deltaMinutes * MIN;
      } else span.end = Math.max(originalStart + MIN_DRAG_MINUTES * MIN, originalEnd + deltaMinutes * MIN);
      setDrag({ type: "move", id: meeting.id, start: span.start, end: span.end, columnIndex: span.columnIndex });
    }, (upEvent) => {
      setDrag(null);
      if (!didMove) { onOpen(meeting, upEvent.clientX, upEvent.clientY); return; }
      const movedRoomId = columnRoomIds && span.columnIndex !== originalColumnIndex ? columnRoomIds[span.columnIndex] : undefined;
      if (span.start !== originalStart || span.end !== originalEnd || movedRoomId !== undefined) onMove(meeting, span.start, span.end, movedRoomId);
    });
  };

  return { drag, hoverSlot, quickBookSlot, columnRefs, clearHover, trackHover, startCreateDrag, startMeetingDrag };
}
