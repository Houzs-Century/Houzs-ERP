import type { ReactElement } from "react";
import { GuestShell } from "./GuestShell";
import { CARD } from "./guest-booking-styles";
import type { Booking } from "./guest-booking";
import { floorLabel, fmtDay, fmtRange, ms } from "../../lib/meetings";
import { useCancelBooking } from "./use-guest-booking-actions";

export function BookingConfirmation({ booking, onCancelled }: { booking: Booking; onCancelled: () => void }): ReactElement {
  const { isSending, formError, cancelBooking } = useCancelBooking(onCancelled);
  const bookedRoom = typeof booking.room === "string" ? { name: booking.room, floor: booking.floor ?? "", location: booking.location ?? "" } : booking.room;
  return (
    <GuestShell>
      <div className={CARD}>
        {booking.cancelled ? (
          <><h1 className="text-[22px] font-bold">Booking cancelled</h1><p className="text-ink-secondary">The room is free again. You can book a new time with the same link.</p></>
        ) : (
          <>
            <div className="rounded-xl bg-synced-bg px-3.5 py-2.5 font-semibold text-synced">Booked. You are confirmed.</div>
            <h1 className="text-[22px] font-bold">{booking.title || "Your booking"}</h1>
            <div>
              {[
                ["When", `${fmtDay(ms(booking.start))}, ${fmtRange(ms(booking.start), ms(booking.end))}`],
                ["Where", [bookedRoom?.name, floorLabel(bookedRoom?.floor ?? ""), bookedRoom?.location].filter(Boolean).join(", ")],
                ...(booking.people ? [["People", String(booking.people)]] : []),
                ["Booking no.", booking.code],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3 border-t border-border/60 py-2.5"><span className="text-ink-muted">{label}</span><b className="text-right">{value}</b></div>
              ))}
            </div>
          </>
        )}
      </div>
      {!booking.cancelled && <button type="button" disabled={isSending} onClick={() => void cancelBooking()} className="h-12 rounded-xl border border-border bg-surface font-medium text-err">Cancel this booking</button>}
      {formError && <p className="text-err">{formError}</p>}
      {!booking.cancelled && <p className="text-center text-[13px] text-ink-muted">Keep this page's address to see or cancel your booking later. It is yours only. To change the time, cancel and book again.</p>}
    </GuestShell>
  );
}
