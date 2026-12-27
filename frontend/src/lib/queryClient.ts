import { QueryClient, MutationCache } from "@tanstack/react-query";
import { installCrossTabSync, mutationSucceeded, mutationSettled } from "./cross-tab-sync";
import { installQueryPersist } from "./query-persist";
import { invalidate as invalidateReadCache, onApiWrite } from "../api/cache";
import { hasWaitingApproval } from "../components/noticeTodo";

export function retryUnlessClientError(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    return status === 408 || status === 429;
  }
  return true;
}

export function isPagedListKey(key: readonly unknown[]): boolean {
  return typeof key[0] === "string" && key[0].endsWith("-paged");
}

/** A document detail screen (SO, PO, DO, GRN, invoice...): its key ends in
 *  "-detail". Approvals happen on other people's devices, so a detail left open
 *  in the background re-reads when the app comes back (HC-SO-2611-302/A2 still
 *  read "pending" on a phone hours after it was approved, 2026-12-11). */
export function isDocumentDetailKey(key: readonly unknown[]): boolean {
  return typeof key[0] === "string" && key[0].endsWith("-detail");
}

const BELL_KEY = ["announcements-feed", "system"];

/** A write may have decided something the bell still lists as waiting. */
function refreshWaitingApprovals(): void {
  if (hasWaitingApproval(queryClient.getQueryData(BELL_KEY))) void queryClient.invalidateQueries({ queryKey: BELL_KEY });
}

export const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: (_data, _vars, _ctx, mutation) => {
      mutationSucceeded(mutation);
      void queryClient.invalidateQueries({ predicate: (q) => isPagedListKey(q.queryKey) });
      refreshWaitingApprovals();
    },
    onSettled: (_data, _error, _vars, _ctx, mutation) => {
      mutationSettled(mutation);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: (q) => isDocumentDetailKey(q.queryKey),
      retry: retryUnlessClientError,
    },
  },
});

installCrossTabSync(queryClient);

const QUIET_WRITES = [
  /^\/api\/presence/,
  /^\/api\/projects\/[^/]+\/read(\?|$)/,
  /^\/api\/mail-center\/threads\/[^/]+\/replying(\?|$)/,
];
export function isQuietWrite(path: string): boolean {
  return QUIET_WRITES.some((r) => r.test(path));
}
onApiWrite((path) => {
  if (isQuietWrite(path)) return;
  invalidateReadCache("/api");
  if (!path.startsWith("/api/announcements")) refreshWaitingApprovals();
  void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "uq" });
});

installQueryPersist(queryClient);
