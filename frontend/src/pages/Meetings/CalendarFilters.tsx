import { Link2 } from "lucide-react";
import { cn } from "./kit";
import { companyColor, type ColorBy, type Person, type Room } from "../../lib/meetings";
import { BTN, PersonSearch } from "./MeetingsDialogs";

type CalendarFiltersProps = {
  rooms: Room[];
  roomFilter: Record<number, boolean>;
  onRoomFilterChange: (next: Record<number, boolean>) => void;
  colorBy: ColorBy;
  onColorByChange: (next: ColorBy) => void;
  companies: string[];
  onlyMine: boolean;
  onOnlyMineChange: (next: boolean) => void;
  overlay: string[];
  onOverlayChange: (next: string[]) => void;
  people: Map<string, Person>;
  personList: Person[];
  me: string;
  onMakeLink: () => void;
};

export function CalendarFilters({ rooms, roomFilter, onRoomFilterChange, colorBy, onColorByChange, companies, onlyMine, onOnlyMineChange, overlay, onOverlayChange, people, personList, me, onMakeLink }: CalendarFiltersProps) {
  return (
    <>
      <div>
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Rooms</div>
        {rooms.filter((r) => r.active).map((r) => (
          <label key={r.id} className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-[13px]">
            <input type="checkbox" checked={roomFilter[r.id] !== false} onChange={(event) => onRoomFilterChange({ ...roomFilter, [r.id]: event.target.checked })} style={{ accentColor: r.color }} />
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: r.color }} />{r.name} · {r.seats}
          </label>
        ))}
        {rooms.length === 0 && <p className="text-[12px] text-ink-muted">No rooms yet.</p>}
      </div>
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Colour by</div>
        <div className="flex overflow-hidden rounded-full border border-border">
          {([["room", "Room"], ["company", "Company"], ["me", "Me"]] as const).map(([k, l]) => <button key={k} type="button" onClick={() => onColorByChange(k)} className={cn("h-10 flex-1 text-[12px] lg:h-8", colorBy === k ? "bg-primary-soft font-semibold text-primary-ink" : "bg-surface")}>{l}</button>)}
        </div>
        {colorBy === "me" && <div className="mt-1.5 flex flex-col gap-0.5 text-[12px]"><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-primary" />I organise</span><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[#039be5]" />I'm invited</span><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[#9aa0a6]" />Others (room taken)</span></div>}
        {colorBy === "company" && <div className="mt-1.5 flex flex-col gap-0.5 text-[12px]">{companies.map((c) => <span key={c}><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: companyColor(c, companies) }} />{c}</span>)}</div>}
      </div>
      <div>
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Show</div>
        <label className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-[13px]"><input type="checkbox" checked={onlyMine} onChange={(event) => onOnlyMineChange(event.target.checked)} />Only my meetings</label>
        {overlay.map((o) => <label key={o} className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-[13px]"><input type="checkbox" checked onChange={() => onOverlayChange(overlay.filter((x) => x !== o))} />{people.get(o)?.name ?? o}'s meetings</label>)}
        <PersonSearch people={personList} exclude={[me, ...overlay]} placeholder="Add a colleague's calendar" onPick={(k) => { onOverlayChange([...overlay, k]); onOnlyMineChange(true); }} />
      </div>
      <button type="button" className={cn(BTN, "justify-center max-lg:h-11")} onClick={onMakeLink}><Link2 size={15} />Make a guest booking link</button>
    </>
  );
}
