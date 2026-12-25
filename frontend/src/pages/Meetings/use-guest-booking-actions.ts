import { useState } from "react";
import { errorText } from "./kit";
import { callGuestApi } from "./guest-api";
import type { Booking, BookingPayload } from "./guest-booking";

export type BookRoomState = {
  isSending: boolean;
  formError: string | null;
  clearFormError: () => void;
  submitBooking: (payload: BookingPayload, day: string) => Promise<void>;
};

export type CancelBookingState = {
  isSending: boolean;
  formError: string | null;
  cancelBooking: () => Promise<void>;
};

export function useBookRoom(code: string, onBooked: (booking: Booking) => void, reloadDay: (dayKey: string) => void): BookRoomState {
  const [isSending, setIsSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const submitBooking = async (payload: BookingPayload, day: string): Promise<void> => {
    setIsSending(true);
    setFormError(null);
    try {
      const bookResponse = await callGuestApi<{ token: string; booking: Booking }>(`/links/${encodeURIComponent(code)}/book`, { method: "POST", body: JSON.stringify(payload) });
      window.history.replaceState(null, "", `/book/${encodeURIComponent(code)}?b=${bookResponse.token}`);
      onBooked(bookResponse.booking);
      window.scrollTo({ top: 0 });
    } catch (err) {
      setFormError(errorText(err));
      reloadDay(day);
    } finally {
      setIsSending(false);
    }
  };

  return { isSending, formError, clearFormError: () => setFormError(null), submitBooking };
}

export function useCancelBooking(onCancelled: () => void): CancelBookingState {
  const [isSending, setIsSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const cancelBooking = async (): Promise<void> => {
    const bookingToken = new URLSearchParams(window.location.search).get("b");
    if (!bookingToken) return;
    setIsSending(true);
    try {
      await callGuestApi(`/bookings/${bookingToken}/cancel`, { method: "POST" });
      onCancelled();
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setIsSending(false);
    }
  };

  return { isSending, formError, cancelBooking };
}
