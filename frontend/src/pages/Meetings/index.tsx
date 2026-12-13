import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { PHONE_QUERY, useIsDesktop } from "./kit";
import { api, cn, openLoadedTab, TabStrip, useErpName, useMediaQuery } from "./kit";
import { canPreviewType } from "../MailCenter/mail-attach-preview";
import {
  DAY, GRID_TO, HOUR, MIN, MONTH_NAMES, addDays, atHour, draftFrom, emptyDraft, fmtDay, ms, nextStart, peopleOf, startOfDay, startOfWeek,
  meetingColor, type ColorBy, type Draft, type Meeting, type Room, bestRoom } from "../../lib/meetings";
import { ListView, MiniMonth, MonthView, RoomsTimeline, TimeGrid, buildRoomColumns } from "./MeetingsCalendar";
import { RoomWeek } from "./RoomWeek";
import { BTN, ConflictDialog, MeetingDetail, MeetingEditor, PRI, QuickBook, ScopeQuestion } from "./MeetingsDialogs";
import { EmailPage, LinkDialog, LinksPage, LogPage, MyMeetings, RoomDialog, RoomsPage, roomForm } from "./MeetingsAdmin";
import { CalendarFilters } from "./CalendarFilters";
import { CalendarFilterSheet } from "./CalendarFilterSheet";
import { CalendarToolbar } from "./CalendarToolbar";
import { useAdminTabData } from "./use-admin-tab-data";
import { useMeetingActions } from "./use-meeting-actions";
import { useMeetingDialogs } from "./use-meeting-dialogs";
import { useMeetingsData } from "./use-meetings-data";
import { useMeetingsRoute } from "./use-meetings-route";
import { useToast } from "./use-toast";


const COLOR_KEY = "meetings.colorBy";
const PANEL_KEY = "meetings.panel";

export function Meetings({ embedded = false }: { embedded?: boolean }) {
  const erpName = useErpName();
  const { tab, view, anchor, patch, setAnchor } = useMeetingsRoute();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const { toast, flash, showError } = useToast();
  const { boot, bootError, meetings, calError, hasLoadedCalendar, now, tick, reload } = useMeetingsData(view, anchor, isPhone);
  const { mine, mineError, links, linksNextCursor, linksError, isLoadingMoreLinks, loadMoreLinks, log, logError } = useAdminTabData(tab, tick, boot, showError);
  const dialogs = useMeetingDialogs();
  const { detail, setDetail, quick, setQuick, editor, setEditor, setPendingFiles, pendingFiles, conflict, setConflict, scopeAsk, setScopeAsk, roomEdit, setRoomEdit, linkEdit, setLinkEdit, dialogError, setDialogError } = dialogs;
  const { saving, save, act, openMeeting, saveRoom, saveLink, toggleLink } = useMeetingActions(dialogs, flash, showError, reload);

  const [colorBy, setColorBy] = useState<ColorBy>(() => { try { return (localStorage.getItem(COLOR_KEY) ?? "room") as ColorBy; } catch { return "room"; } });
  const [roomFilter, setRoomFilter] = useState<Record<number, boolean>>({});
  const [onlyMine, setOnlyMine] = useState(false);
  const [overlay, setOverlay] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const isDesktop = useIsDesktop();
  const isFilterSheetShown = isFiltersOpen && !isDesktop;
  const [isPanelOpen, setIsPanelOpen] = useState(() => { try { const saved = localStorage.getItem(PANEL_KEY); if (saved) return saved === "open"; } catch { } return typeof window !== "undefined" && window.innerWidth >= 1280; });

  useEffect(() => { try { localStorage.setItem(COLOR_KEY, colorBy); } catch { } }, [colorBy]);
  useEffect(() => { try { localStorage.setItem(PANEL_KEY, isPanelOpen ? "open" : "closed"); } catch { } }, [isPanelOpen]);
  useEffect(() => {
    if (!isFilterSheetShown) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setIsFiltersOpen(false); };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isFilterSheetShown]);
  useEffect(() => {
    if (!datePickerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setDatePickerOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [datePickerOpen]);

  const me = boot?.me ?? "";
  const rooms: Room[] = boot?.rooms ?? [];
  const people = useMemo(() => new Map((boot?.people ?? []).map((p) => [p.key, p])), [boot]);
  const companies = useMemo(() => [...new Set((boot?.people ?? []).map((p) => p.company).filter(Boolean))].sort(), [boot]);
  const colorOf = useCallback((m: Meeting) => meetingColor(m, colorBy, me, rooms, people, companies), [colorBy, me, rooms, people, companies]);
  const canChange = useCallback((m: Meeting) => m.organizer === me || m.bookedBy === me, [me]);
  const hasActiveFilters = onlyMine || overlay.length > 0 || Object.values(roomFilter).includes(false);
  const shown = meetings.filter((m) => {
    if (m.roomId && roomFilter[m.roomId] === false) return false;
    if (onlyMine && !peopleOf(m).includes(me) && !overlay.some((o) => peopleOf(m).includes(o))) return false;
    if (query) {
      const hay = `${m.title} ${peopleOf(m).map((k) => people.get(k)?.name ?? k).join(" ")} ${rooms.find((r) => r.id === m.roomId)?.name ?? ""} ${m.guest?.name ?? ""}`.toLowerCase();
      if (!hay.includes(query.toLowerCase())) return false;
    }
    return true;
  });
  const busyRoomsFor = (d: Draft) => new Set(meetings.filter((m) => m.id !== d.id && m.roomId && m.status !== "ended" && ms(m.start) < d.end && d.start < ms(m.end)).map((m) => m.roomId as number));
  const freeRoomFor = (slotStart: number, slotEnd: number) =>
    bestRoom(rooms, 1, new Set(meetings.filter((m) => m.roomId && m.status !== "ended" && ms(m.start) < slotEnd && slotStart < ms(m.end)).map((m) => m.roomId as number)))?.id ?? null;

  const newDraft = (startTime?: number, endTime?: number, roomId?: number | null) => {
    const start = startTime ?? nextStart(Date.now(), anchor);
    const end = endTime ?? start + HOUR;
    return emptyDraft(me, start, end, roomId !== undefined ? roomId : freeRoomFor(start, end));
  };
  const handleQueryChange = (value: string) => { setQuery(value); if (value) patch({ view: "list" }); };

  const unread = boot?.unread ?? 0;
  const tabs = [
    { value: "calendar" as const, label: "Calendar" },
    { value: "mine" as const, label: unread ? `My meetings · ${unread}` : "My meetings" },
    { value: "rooms" as const, label: `Rooms · ${rooms.filter((r) => r.active).length}` },
    { value: "links" as const, label: "Guest links" },
    { value: "email" as const, label: "Email and WhatsApp", show: !!boot?.canManage },
    { value: "log" as const, label: "Change log", show: !!boot?.canManage },
  ];
  const step = (dir: number) => {
    if (view === "month") { const date = new Date(anchor); date.setMonth(date.getMonth() + dir, 1); setAnchor(date.getTime()); }
    else setAnchor(addDays(anchor, dir * (view === "week" ? (isPhone ? 3 : 7) : view === "workweek" || view === "list" ? 7 : 1)));
  };
  const titleMonth = MONTH_NAMES[new Date(view === "week" || view === "workweek" ? startOfWeek(anchor) + 3 * DAY : anchor).getMonth()];
  const isDayTitle = view === "day" || view === "rooms";
  const title = isDayTitle ? (isPhone ? `${new Date(anchor).getDate()} ${MONTH_NAMES[new Date(anchor).getMonth()].slice(0, 3)}` : fmtDay(anchor)) : `${isPhone ? titleMonth.slice(0, 3) : titleMonth} ${new Date(anchor).getFullYear()}`;
  const days = view === "day" ? [startOfDay(anchor)]
    : view === "week" && isPhone ? Array.from({ length: 3 }, (_, i) => addDays(startOfDay(anchor), i))
    : Array.from({ length: view === "workweek" ? 5 : 7 }, (_, i) => addDays(startOfWeek(anchor), i));
  const cal = { meetings: shown, rooms, people, colorOf, now, onOpen: (m: Meeting, x: number, y: number) => void openMeeting(m, x, y) };
  const startNewBooking = () => setEditor({ draft: newDraft(), isNew: true });

  if (bootError && !boot) {
    return <div className="p-6"><h1 className="mb-2 text-[22px] font-bold">Meetings</h1><p className="text-err">{bootError}</p><button type="button" className={cn(BTN, "mt-3")} onClick={reload}>Try again</button></div>;
  }

  const filterSections = (
    <CalendarFilters rooms={rooms} roomFilter={roomFilter} onRoomFilterChange={setRoomFilter} colorBy={colorBy} onColorByChange={setColorBy} companies={companies}
      onlyMine={onlyMine} onOnlyMineChange={setOnlyMine} overlay={overlay} onOverlayChange={setOverlay} people={people} personList={boot?.people ?? []} me={me}
      onMakeLink={() => { setIsFiltersOpen(false); patch({ tab: "links" }); }} />
  );

  return (
    <div className="flex min-h-0 flex-col" style={{ "--meet-mine": "rgb(var(--hz-primary))", height: embedded ? "100%" : "calc(100dvh - 64px)" } as CSSProperties}>
      <div className={cn("px-4 sm:px-6", embedded ? "pt-1" : "pt-4")}>
        {!embedded && <h1 className="text-[22px] font-bold text-ink">Meetings</h1>}
        {!embedded && <p className="mb-2 hidden text-[13px] text-ink-secondary sm:block">Meeting rooms shared by every company. Book anyone from any company; they see it in their own ERP.</p>}
        <TabStrip value={tab} onChange={(v) => patch({ tab: v === "calendar" ? null : v })} options={tabs} className="mb-0" />
      </div>
      {tab === "calendar" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <CalendarToolbar view={view} anchor={anchor} title={title} isPanelOpen={isPanelOpen} onTogglePanel={() => setIsPanelOpen(!isPanelOpen)} onBook={startNewBooking}
            onAnchorChange={setAnchor} onStep={step} isDatePickerOpen={datePickerOpen} onDatePickerOpenChange={setDatePickerOpen}
            query={query} onQueryChange={handleQueryChange} isSearchOpen={isSearchOpen} onSearchOpenChange={setIsSearchOpen}
            isFilterSheetShown={isFilterSheetShown} hasActiveFilters={hasActiveFilters} onOpenFilters={() => setIsFiltersOpen(true)} onViewChange={(nextView) => patch({ view: nextView })} />
          {calError && <div className="bg-err-bg px-4 py-2 text-[13px] text-err">The calendar could not be loaded: {calError}</div>}
          {!hasLoadedCalendar && !calError && <div className="px-4 py-1.5 text-[12px] text-ink-muted" role="status">Loading meetings...</div>}
          <div className="flex min-h-0 flex-1">
            <aside className={cn("hidden w-[248px] flex-none flex-col gap-3.5 overflow-auto [scrollbar-width:thin] border-r border-border bg-surface p-3.5", isPanelOpen && "lg:flex")}>
              <button type="button" onClick={startNewBooking} className={cn(PRI, "w-full shrink-0 justify-center")}>+ Book a room
              </button>
              <MiniMonth anchor={anchor} week={view === "week" || view === "workweek"} onPick={setAnchor} />
              {filterSections}
              <p className="text-[12px] leading-snug text-ink-muted">Click empty time to quick book, or drag across it. Drag a meeting to move it, drag its bottom edge to change the length.</p>
            </aside>
            <CalendarFilterSheet isShown={isFilterSheetShown} onClose={() => setIsFiltersOpen(false)} query={query} onQueryChange={handleQueryChange}>{filterSections}</CalendarFilterSheet>
            <section className="flex min-w-0 flex-1 flex-col bg-surface" aria-label="Calendar">
              {view === "week" && <RoomWeek {...cal} rooms={rooms.filter((room) => roomFilter[room.id] !== false)} days={days} me={me} canChange={canChange}
                onCreate={(s, e, roomId) => setQuick(newDraft(s, e, roomId))}
                onMove={(m, s, e) => void save({ ...draftFrom(m), start: s, end: e }, false)} />}
              {(view === "day" || view === "workweek") && (
                <TimeGrid {...cal} days={days} me={me} canChange={canChange}
                  roomColumns={view === "day" && !isPhone ? buildRoomColumns(rooms.filter((room) => roomFilter[room.id] !== false), shown, days) : undefined}
                  onCreate={(s, e, roomId) => setQuick(newDraft(s, e, roomId))}
                  onMove={(m, s, e, roomId) => void save({ ...draftFrom(m), start: s, end: e, ...(roomId !== undefined && { roomId }) }, false)} />
              )}
              {view === "month" && <MonthView {...cal} me={me} anchor={anchor} compact={isPhone} onDay={(d) => { setAnchor(d); patch({ view: "day" }); }} onCreate={(d) => setEditor({ draft: newDraft(atHour(d, 10), atHour(d, 11)), isNew: true })} />}
              {view === "rooms" && <RoomsTimeline {...cal} day={startOfDay(anchor)} compact={isPhone} onCreate={(s, e, rid) => setQuick(newDraft(s, e, rid))} />}
              {view === "list" && <ListView {...cal} query={query} me={me} />}
            </section>
          </div>
          <button type="button" onClick={startNewBooking} className={cn(PRI, "fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-4 z-30 min-h-12 shadow-lg lg:hidden")}>+ Book a room</button>
        </div>
      )}
      {tab !== "calendar" && (
        <div className="flex-1 overflow-auto px-4 pb-10 pt-4 sm:px-6">
          {tab === "mine" && <MyMeetings meetings={mine?.meetings ?? null} notices={mine?.notifications ?? []} rooms={rooms} people={people} me={me} now={now} error={mineError}
            onOpen={(m) => { patch({ tab: null, view: "week", date: new Date(ms(m.start)).toISOString().slice(0, 10) }); void openMeeting(m, window.innerWidth / 2, 200); }} />}
          {tab === "rooms" && <RoomsPage rooms={rooms} meetings={meetings} now={now} canManage={!!boot?.canManage}
            onAdd={() => { setDialogError(null); setRoomEdit({ form: roomForm(null, rooms.length), future: 0 }); }}
            onEdit={(r) => { setDialogError(null); setRoomEdit({ form: roomForm(r, rooms.length), future: meetings.filter((m) => m.roomId === r.id && ms(m.start) > now).length }); }}
            onBook={(r) => { patch({ tab: null, view: "rooms" }); setEditor({ draft: newDraft(undefined, undefined, r.id), isNew: true }); }} />}
          {tab === "links" && <LinksPage links={links} error={linksError} hasMore={linksNextCursor !== null} isLoadingMore={isLoadingMoreLinks} onRetry={reload} onLoadMore={() => void loadMoreLinks()} rooms={rooms} people={people} origin={window.location.origin} flash={flash}
            onCreate={() => { setDialogError(null); setLinkEdit(true); }}
            onToggle={(l) => toggleLink(l)} />}
          {tab === "email" && <EmailPage erpName={erpName} />}
          {tab === "log" && <LogPage log={log} people={people} error={logError} />}
        </div>
      )}

      {detail && (
        <MeetingDetail m={detail.m} rooms={rooms} people={people} me={me} x={detail.x} y={detail.y} color={colorOf(detail.m)} history={detail.history} files={detail.files}
          canChange={canChange(detail.m)} busy={saving} onClose={() => setDetail(null)}
          onFile={(f) => { const path = `/api/meetings/meetings/${detail.m.id}/files/${f.id}`; (canPreviewType(f.mime_type ?? "") ? openLoadedTab(() => api.fetchBlobUrl(path), 60_000) : api.downloadFile(path, f.file_name)).catch((error) => showError(error)); }}
          onEdit={() => { setPendingFiles([]); setEditor({ draft: draftFrom(detail.m), isNew: false }); setDetail(null); }}
          onCancel={() => setScopeAsk({ act: "cancel", draft: draftFrom(detail.m), m: detail.m })}
          onStart={() => void act(detail.m, "start")} onEnd={() => void act(detail.m, "end")} />
      )}
      {quick && <QuickBook draft={quick} rooms={rooms} people={boot?.people ?? []} busyRoomsFor={busyRoomsFor} saving={saving} canMakeMeet={Boolean(boot?.meetConnected)} onClose={() => setQuick(null)} onMore={(d) => { setQuick(null); setPendingFiles([]); setEditor({ draft: d, isNew: true }); }} onSave={(d) => void save(d, true)} />}
      {editor && (
        <MeetingEditor draft={editor.draft} isNew={editor.isNew} me={me} rooms={rooms} people={boot?.people ?? []} peopleMap={people} meetings={meetings} now={now}
          canMakeMeet={Boolean(boot?.meetConnected)}
          busyRoomsFor={busyRoomsFor} saving={saving} pendingFiles={pendingFiles} onFiles={setPendingFiles} onClose={() => setEditor(null)}
          onSave={(d) => {
            const orig = meetings.find((m) => m.id === d.id);
            if (!editor.isNew && d.seriesId && orig) setScopeAsk({ act: "save", draft: d, m: orig });
            else void save(d, editor.isNew);
          }} />
      )}
      {conflict && <ConflictDialog reply={conflict.reply} draft={conflict.draft} rooms={rooms} people={people} onClose={() => setConflict(null)} onApply={(d) => void save(d, conflict.isNew)} />}
      {scopeAsk && (
        <ScopeQuestion title={scopeAsk.m.title} act={scopeAsk.act} isRepeating={Boolean(scopeAsk.m.seriesId)} onClose={() => setScopeAsk(null)}
          onPick={(scope) => { const a = scopeAsk; setScopeAsk(null); if (a.act === "cancel") void act(a.m, "cancel", scope); else void save(a.draft, false, scope); }} />
      )}
      {roomEdit && <RoomDialog initial={roomEdit.form} locations={[...new Set(rooms.map((r) => r.location).filter(Boolean))]} futureBookings={roomEdit.future} saving={saving} error={dialogError} onClose={() => setRoomEdit(null)} onSave={(f) => void saveRoom(f)} />}
      {linkEdit && <LinkDialog people={boot?.people ?? []} saving={saving} error={dialogError} onClose={() => setLinkEdit(false)} onSave={(l) => void saveLink(l)} />}
      {toast && <div role="status" className="fixed bottom-5 left-1/2 z-[60] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg bg-[#2b2f2d] px-4 py-2.5 text-[13px] text-white shadow-lg">{toast}</div>}
    </div>
  );
}
