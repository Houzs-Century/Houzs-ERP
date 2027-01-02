import { useQueryClient } from "@tanstack/react-query";
import { LorryRoomPanel, RoomDayPicker, useRoomDay } from "../pages/scm-v2/fleet/LorryRoom";
import { useFleetDayRoom } from "../vendor/scm/lib/fleet-day-queries";
import type { LorryRow } from "../vendor/scm/lib/lorries-queries";
import { invalidateMobileLists } from "./sharedInvalidate";

/** The day picker above the phone's Lorries list. */
export function MobileLorryRoomDay() {
  const [day, setDay] = useRoomDay();
  const room = useFleetDayRoom(day);
  return <div className="mb-3"><RoomDayPicker day={day} onDay={setDay} read={room} /></div>;
}

/** The room and its limits on a lorry's card in the phone's Lorries list. */
export function MobileLorryRoom({ lorry }: { lorry: LorryRow }) {
  const qc = useQueryClient();
  const [day] = useRoomDay();
  const room = useFleetDayRoom(day).data?.lorries.find((r) => r.lorryId === lorry.id);
  if (!room) return null;
  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line2)" }}>
      <LorryRoomPanel lorry={lorry} room={room} onSaved={() => invalidateMobileLists(qc)} />
    </div>
  );
}
