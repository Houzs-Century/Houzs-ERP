import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { groupNotices, type NoticeGroups, type NoticeRow } from "../components/notificationGroups";
import {
  ANNOUNCEMENT_FEED_KEY,
  announcementFeedKey,
  useAnnouncementBanner,
  type BannerResponse,
} from "../components/useAnnouncementBanner";
import { useVisiblePoll } from "../lib/visiblePoll";
import { useNotifications } from "./useNotifications";

const POLL_MS = 180_000;
const SYSTEM_KEY = announcementFeedKey("system");

export type NotificationGroupsState = NoticeGroups & {
  loading: boolean;
  loadFailed: boolean;
  actionError: string | null;
  markingUpdates: boolean;
  markRead: (row: NoticeRow) => void;
  markUpdatesRead: () => void;
  reload: () => void;
};

/** The reader's notices in two groups, To do and Updates, with the actions on them. Shared by both shells. */
export function useNotificationGroups(): NotificationGroupsState {
  const { user } = useAuth();
  const qc = useQueryClient();
  const projects = useNotifications();
  const human = useAnnouncementBanner({ scope: "human" });
  const system = useQuery({
    queryKey: SYSTEM_KEY,
    queryFn: () => api.get<BannerResponse>("/api/announcements/banner?scope=system"),
    staleTime: POLL_MS,
    enabled: !!user?.id,
  });
  useVisiblePoll(SYSTEM_KEY, POLL_MS, !!user?.id);
  const [actionError, setActionError] = useState<string | null>(null);
  const [markingUpdates, setMarkingUpdates] = useState(false);

  const { notices, ackedIds, ack } = human;
  const { feed, unreadByProject, markAllRead, reload: reloadProjects } = projects;
  const groups = useMemo(
    () => groupNotices({
      announcements: notices,
      announcementAcks: ackedIds,
      system: system.data?.data ?? [],
      systemAcks: new Set(system.data?.ackedIds ?? []),
      feed,
      unreadByProject,
      now: Date.now(),
    }),
    [notices, ackedIds, system.data, feed, unreadByProject],
  );

  const ackSystem = useCallback(async (ids: string[]): Promise<number> => {
    if (ids.length === 0) return 0;
    await qc.cancelQueries({ queryKey: SYSTEM_KEY });
    qc.setQueryData<BannerResponse>(SYSTEM_KEY, (d) => d && { ...d, ackedIds: [...new Set([...(d.ackedIds ?? []), ...ids])] });
    const results = await Promise.allSettled(ids.map((id) => api.post(`/api/announcements/${id}/ack`)));
    void qc.invalidateQueries({ queryKey: ANNOUNCEMENT_FEED_KEY });
    return results.filter((r) => r.status === "rejected").length;
  }, [qc]);

  const markRead = useCallback((row: NoticeRow) => {
    if (!row.notice || !row.unread) return;
    setActionError(null);
    if (row.kind === "announcement") return void ack(row.notice);
    void ackSystem([row.notice.id]).then((failed) => {
      if (failed > 0) setActionError("That could not be marked as read. Please try again.");
    });
  }, [ack, ackSystem]);

  const markUpdatesRead = useCallback(() => {
    if (markingUpdates) return;
    setActionError(null);
    setMarkingUpdates(true);
    const unread = groups.updates.filter((r) => r.unread && r.notice);
    for (const r of unread) if (r.kind === "announcement" && r.notice) void ack(r.notice);
    void Promise.all([ackSystem(unread.flatMap((r) => (r.kind === "system" && r.notice ? [r.notice.id] : []))), markAllRead()])
      .then(([failed, p]) => {
        if (failed + p.failed > 0) setActionError("Some updates could not be marked as read. Please try again.");
      })
      .finally(() => setMarkingUpdates(false));
  }, [groups.updates, ack, ackSystem, markAllRead, markingUpdates]);

  const reload = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ANNOUNCEMENT_FEED_KEY });
    reloadProjects();
  }, [qc, reloadProjects]);

  return {
    ...groups,
    loading: human.loading || (!!user?.id && system.isPending) || projects.loading,
    loadFailed: human.loadFailed || system.isError || projects.loadFailed,
    actionError,
    markingUpdates,
    markRead,
    markUpdatesRead,
    reload,
  };
}
