import { api } from "../api/client";
import { afterTheScreen } from "../lib/sideRequests";
import { useQuery } from "./useQuery";

/**
 * Whether this environment is connected to the Houzs IT Hub.
 *
 * The IT Support menu row is listed only when this is true. Until the server
 * has said yes — still loading, the request failed, or it answered no — the
 * row stays out of the menu: a row that opens a page which can only say "not
 * connected" teaches people the feature is broken. The page itself stays
 * reachable by its address either way.
 */
export function useItSupportConnected(): boolean {
  return useItSupportStatus().connected;
}

/** The same answer, and whether the server has given it yet (or failed to). */
export function useItSupportStatus(): { connected: boolean; known: boolean } {
  const q = useQuery<{ connected: boolean }>(
    "/api/it-support/status",
    () => afterTheScreen(() => api.get<{ connected: boolean }>("/api/it-support/status")),
    [],
    { staleTime: 5 * 60_000 },
  );
  return { connected: q.data?.connected === true, known: !q.loading };
}

/** Drops the IT Support and Meetings rows unless this environment is connected to the
 *  IT Hub: Meetings keeps its rooms and bookings there and uses the same two secrets. */
export function withoutUnconnectedItSupport<T extends { to?: string }>(tabs: T[], connected: boolean): T[] {
  return connected ? tabs : tabs.filter((t) => t.to !== "/it-support" && t.to !== "/meetings");
}
