import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { Button } from "../components/Button";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";
import { moduleText, plainText } from "./aiApprovalWords";

export type AiChangeStatus = "open" | "window_passed" | "cannot" | "undo_waiting" | "undone" | "is_undo";

export type AiChange = {
  id: string;
  at: string;
  name: string;
  module: string;
  title: string;
  status: AiChangeStatus;
  reason: string;
  putBack: string;
  canUndo: boolean;
};

const KEY = ["ai-connector", "ai-changes"] as const;

/** What a row says about its Undo. */
export function undoNote(c: AiChange): string {
  if (c.status === "is_undo") return "This was an undo.";
  if (c.status === "undone") return "Undone.";
  if (c.status === "undo_waiting") return "An undo is waiting for your Approve above.";
  if (c.status === "window_passed") return "Older than 7 days: change it in the ERP.";
  if (c.status === "cannot") return c.reason;
  return c.putBack ? `Undo puts back ${c.putBack}.` : "";
}

/**
 * AI changes of the last 30 days (owner 2026-12-17). Undo is a reversal, never a delete: it prepares the
 * reverse change, which waits on the approval list for the person's own Approve. Offered within 7 days to the
 * person who made the change or a super admin.
 */
export function AiChanges({ all }: { all: boolean }) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...KEY, all],
    queryFn: ({ signal }) => api.get<{ items: AiChange[] }>(`/api/mcp-admin/me/ai-changes${all ? "?all=1" : ""}`, { signal }),
  });
  const undo = useMutation({
    mutationFn: (id: string) => api.post<{ ok: boolean; message: string }>(`/api/mcp-admin/me/ai-changes/${encodeURIComponent(id)}/undo`),
    onSuccess: (r) => setMsg(r.message),
    onError: writeFailedAs("The undo was not prepared"),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ["ai-connector", "approvals"] });
    },
  });
  const items = q.data?.items ?? [];
  if (!q.isLoading && !q.isError && items.length === 0 && !msg) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface" aria-labelledby="ai-changes-title">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <History size={18} className="text-ink-secondary" aria-hidden="true" />
        <h2 id="ai-changes-title" className="text-sm font-semibold text-ink">
          AI changes (last 30 days)
        </h2>
      </div>
      {msg && (
        <p role="status" className="border-b border-border px-4 py-3 text-sm text-ink sm:px-5">
          {msg}
        </p>
      )}
      {q.isError && (
        <p role="alert" className="px-4 py-3 text-sm text-err sm:px-5">
          {q.error instanceof Error ? q.error.message : "The list could not be loaded."}
        </p>
      )}
      <ul className="divide-y divide-border">
        {items.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5">
            <div className="min-w-0 space-y-1">
              <p className="break-words text-sm text-ink">{plainText(c.title)}</p>
              <p className="text-xs text-ink-muted">
                {c.at.slice(0, 16).replace("T", " ")} · {c.name} · {moduleText(c.module)}
              </p>
              <p className="text-xs text-ink-secondary">{undoNote(c)}</p>
            </div>
            {c.canUndo && (
              <Button variant="secondary" disabled={undo.isPending} onClick={() => undo.mutate(c.id)}>
                Undo
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
