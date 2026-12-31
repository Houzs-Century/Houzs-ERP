import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { isTodo } from "../components/noticeTodo";
import { announcementFeedKey, useAnnouncementBanner, type BannerResponse } from "../components/useAnnouncementBanner";
import { afterTheScreen } from "../lib/sideRequests";
import { useVisiblePoll } from "../lib/visiblePoll";

const POLL_MS = 180_000;
export const SYSTEM_NOTICES_KEY = announcementFeedKey("system");

export function useSystemNotices() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: SYSTEM_NOTICES_KEY,
    queryFn: () => afterTheScreen(() => api.get<BannerResponse>("/api/announcements/banner?scope=system")),
    staleTime: POLL_MS,
    enabled: !!user?.id,
  });
  useVisiblePoll(SYSTEM_NOTICES_KEY, POLL_MS, !!user?.id);
  return query;
}

/** The red number, without loading the grouped list: every notice that waits on the reader, and the machine part of it. */
export function useTodoCount(): { total: number; system: number } {
  const human = useAnnouncementBanner({ scope: "human" });
  const { data } = useSystemNotices();
  const acked = new Set(data?.ackedIds ?? []);
  const system = (data?.data ?? []).filter((n) => isTodo(n, "system", acked.has(n.id))).length;
  const posts = human.notices.filter((n) => isTodo(n, "announcement", human.ackedIds.has(n.id))).length;
  return { total: posts + system, system };
}
