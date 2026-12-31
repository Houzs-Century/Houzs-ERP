import { queryClient } from "../lib/queryClient";
import { api } from "../api/client";
import { todayMyt } from "../vendor/scm/lib/dates";
import type { AuthUser } from "../types";
import { opensOnCalendar } from "./firstTab";

export type CalProject = {
  id: number;
  code: string | null;
  name: string;
  stage: string | null;
  status: string | null;
  brand: string | null;
  organizer: string | null;
  start_date: string;
  end_date: string | null;
  venue: string | null;
  state: string | null;
  active_section_name: string | null;
  sections_total: number | null;
  event_type_name: string | null;
};

export type CalTask = {
  id: number;
  project_id: number;
  project_code: string | null;
  project_name: string | null;
  brand: string | null;
  organizer: string | null;
  title: string;
  due_date: string;
  status: string | null;
  project_status: string | null;
  owner_name: string | null;
  is_overdue: number | null;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** One month of the phone Calendar (`month` counts from 0). The start-up and the page ask with this, so they share one request. */
export function calendarMonthQuery(year: number, month: number) {
  const from = `${year}-${pad(month + 1)}-01`;
  const to = `${year}-${pad(month + 1)}-${pad(new Date(year, month + 1, 0).getDate())}`;
  return {
    queryKey: ["mobile-calendar", from, to],
    queryFn: () => api.get<{ projects: CalProject[]; tasks: CalTask[] }>(`/api/projects/calendar/events?from=${from}&to=${to}`),
    staleTime: 30_000,
  };
}

/** Ask for this month and the Calendar's code while the phone app is still loading. */
export function startCalendarEarly(user: AuthUser): Promise<unknown> | undefined {
  if (!opensOnCalendar(user)) return undefined;
  const today = todayMyt();
  void queryClient.prefetchQuery(calendarMonthQuery(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1));
  return import("./MobileCalendar");
}
