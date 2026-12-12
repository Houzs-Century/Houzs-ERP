import { useEffect, useMemo, useState } from "react";
import { callGuestApi } from "./guest-api";
import { createDayAvailability, listBookableDays, type DayAvailability, type DayInfo, type LinkInfo } from "./guest-booking";

export type DayAvailabilityState = {
  days: string[];
  chosen: string | null;
  isLoadingDay: boolean;
  availability: DayAvailability;
  reloadDay: (dayKey: string) => void;
};

export function useDayAvailability(code: string, link: LinkInfo, day: string | null, nowMs: number): DayAvailabilityState {
  const [dayInfo, setDayInfo] = useState<DayInfo | null>(null);
  const days = useMemo(() => listBookableDays(link, nowMs), [link, nowMs]);
  const chosen = day ?? days.at(0) ?? null;

  const reloadDay = (dayKey: string): void => {
    callGuestApi<DayInfo>(`/links/${encodeURIComponent(code)}/day?day=${dayKey}`).then(setDayInfo).catch(() => setDayInfo({ day: dayKey, open: false, rooms: [] }));
  };
  useEffect(() => { if (chosen) reloadDay(chosen); }, [link, chosen]); // eslint-disable-line react-hooks/exhaustive-deps -- reloadDay reads only code

  const loadedDay = dayInfo?.day === chosen ? dayInfo : null;
  return { days, chosen, isLoadingDay: loadedDay === null && !!chosen, availability: createDayAvailability(link, loadedDay, chosen, nowMs), reloadDay };
}
