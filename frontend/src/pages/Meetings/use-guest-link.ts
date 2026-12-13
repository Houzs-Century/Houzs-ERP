import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { errorText } from "./kit";
import { callGuestApi } from "./guest-api";
import type { Booking, Company, LinkInfo } from "./guest-booking";

export type GuestLinkState = {
  link: LinkInfo | null;
  companies: Company[];
  error: string | null;
  booking: Booking | null;
  setBooking: Dispatch<SetStateAction<Booking | null>>;
  markBookingCancelled: () => void;
};

export function useGuestLink(code: string): GuestLinkState {
  const [token] = useState(() => new URLSearchParams(window.location.search).get("b"));
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);

  useEffect(() => {
    if (token) {
      callGuestApi<{ booking: Booking }>(`/bookings/${token}`).then((bookingResponse) => setBooking(bookingResponse.booking)).catch((error) => setError(errorText(error)));
      return;
    }
    callGuestApi<{ link: LinkInfo; companies?: Company[] }>(`/links/${encodeURIComponent(code)}`)
      .then((linkResponse) => { setLink(linkResponse.link); setCompanies(linkResponse.companies ?? []); })
      .catch((error) => setError(errorText(error)));
  }, [code, token]);

  const markBookingCancelled = (): void => setBooking((current) => (current ? { ...current, cancelled: true } : current));

  return { link, companies, error, booking, setBooking, markBookingCancelled };
}
