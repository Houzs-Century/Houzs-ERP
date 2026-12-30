import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { afterTheScreen } from "../lib/sideRequests";
import { announcementFeedKey, type BannerResponse } from "../components/useAnnouncementBanner";

/** Announcements people wrote that the reader has not confirmed (owner 2026-07-21: a
 *  broadcast must show on the phone's badges). Machine notices are counted by
 *  useNotificationGroups. Same query as the Announcements screen, so no extra read. */
export function useAnnouncementUnread(): number {
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: announcementFeedKey("human"),
    queryFn: () => afterTheScreen(() => api.get<BannerResponse>("/api/announcements/banner?scope=human")),
    staleTime: 180_000,
    refetchInterval: 180_000,
    enabled: !!user?.id,
  });
  const acked = new Set(data?.ackedIds ?? []);
  return (data?.data ?? []).filter((a) => !acked.has(a.id)).length;
}
