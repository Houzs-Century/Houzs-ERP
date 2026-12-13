import { useState, type ReactElement } from "react";
import { BookingConfirmation } from "./BookingConfirmation";
import { GuestBookingForm } from "./GuestBookingForm";
import { GuestShell } from "./GuestShell";
import { CARD } from "./guest-booking-styles";
import { useGuestLink } from "./use-guest-link";


export function MeetingBook(): ReactElement {
  const code = decodeURIComponent(window.location.pathname.split("/")[2] ?? "");
  const { link, companies, error, booking, setBooking, markBookingCancelled } = useGuestLink(code);
  const [nowMs] = useState(() => Date.now());

  if (error) return <GuestShell><div className={CARD}><h1 className="text-[20px] font-bold">This booking link is not active</h1><p className="text-ink-secondary">{/not active/i.test(error) ? "" : `${error} `}Ask the person who sent it for a new link.</p></div></GuestShell>;
  if (booking) return <BookingConfirmation booking={booking} onCancelled={markBookingCancelled} />;
  if (!link) return <GuestShell><p className="text-ink-muted">Loading...</p></GuestShell>;
  return <GuestBookingForm code={code} link={link} companies={companies} nowMs={nowMs} onBooked={setBooking} />;
}
