import { useEffect, useState } from "react";
import { api, useRefreshMeetingsUnread } from "./kit";
import type { Bootstrap, GuestLink, Meeting, MeetingsTab, Notice } from "../../lib/meetings";
import { errorMessage } from "./use-toast";

const LOG_NEEDS_MANAGE = "You need Manage meeting rooms to see the change log.";
type GuestLinksReply = { links: GuestLink[]; nextCursor: number | null };
export type LogEntry = { at: string; who: string; text: string };

export type AdminTabData = {
  mine: { meetings: Meeting[]; notifications: Notice[] } | null;
  mineError: string | null;
  links: GuestLink[] | null;
  linksNextCursor: number | null;
  linksError: string | null;
  isLoadingMoreLinks: boolean;
  loadMoreLinks: () => Promise<void>;
  log: LogEntry[] | null;
  logError: string | null;
};

export function useAdminTabData(tab: MeetingsTab, tick: number, boot: Bootstrap | null, showError: (error: unknown) => void): AdminTabData {
  const refreshUnread = useRefreshMeetingsUnread();
  const [mine, setMine] = useState<{ meetings: Meeting[]; notifications: Notice[] } | null>(null);
  const [mineError, setMineError] = useState<string | null>(null);
  const [links, setLinks] = useState<GuestLink[] | null>(null);
  const [linksNextCursor, setLinksNextCursor] = useState<number | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [isLoadingMoreLinks, setIsLoadingMoreLinks] = useState(false);
  const [log, setLog] = useState<LogEntry[] | null>(null);
  const [logError, setLogError] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== "mine") return;
    let live = true;
    api.get<{ meetings: Meeting[]; notifications: Notice[] }>("/api/meetings/mine")
      .then((r) => { if (!live) return; setMine(r); setMineError(null); if (r.notifications.some((n) => !n.read)) api.post("/api/meetings/notifications/read").then(refreshUnread).catch((error) => console.warn("[meetings] could not mark notifications read", error)); })
      .catch((error) => live && setMineError(errorMessage(error)));
    return () => { live = false; };
  }, [tab, tick, refreshUnread]);
  useEffect(() => {
    if (tab !== "links") return;
    let live = true;
    api.get<GuestLinksReply>("/api/meetings/links")
      .then((linksReply) => {
        if (!live) return;
        const oldestFreshId = linksReply.links.at(-1)?.id ?? 0;
        setLinks((current) => {
          const olderPages = linksReply.nextCursor === null ? [] : (current ?? []).filter((link) => link.id < oldestFreshId);
          if (olderPages.length === 0) setLinksNextCursor(linksReply.nextCursor);
          return [...linksReply.links, ...olderPages];
        });
        setLinksError(null);
      })
      .catch((error) => live && setLinksError(errorMessage(error)));
    return () => { live = false; };
  }, [tab, tick]);
  const loadMoreLinks = async () => {
    if (linksNextCursor === null || isLoadingMoreLinks) return;
    setIsLoadingMoreLinks(true);
    try {
      const nextPage = await api.get<GuestLinksReply>(`/api/meetings/links?cursor=${linksNextCursor}`);
      setLinks((current) => [...(current ?? []), ...nextPage.links]);
      setLinksNextCursor(nextPage.nextCursor);
    } catch (error) { showError(error); } finally { setIsLoadingMoreLinks(false); }
  };
  const hasBooted = boot !== null;
  const canManageRooms = !!boot?.canManage;
  useEffect(() => {
    if (tab !== "log" || !hasBooted) return;
    if (!canManageRooms) { setLogError(LOG_NEEDS_MANAGE); return; }
    let live = true;
    api.get<{ log: LogEntry[] }>("/api/meetings/log").then((logReply) => { if (live) { setLog(logReply.log); setLogError(null); } }).catch((error) => live && setLogError(errorMessage(error)));
    return () => { live = false; };
  }, [tab, tick, hasBooted, canManageRooms]);

  return { mine, mineError, links, linksNextCursor, linksError, isLoadingMoreLinks, loadMoreLinks, log, logError };
}
