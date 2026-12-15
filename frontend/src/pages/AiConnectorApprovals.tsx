import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { Button } from "../components/Button";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";
import { approvalPdf, type ApprovalAttach } from "./aiApprovalPdf";

export type ApprovalItem = { id: string; summary: string; expiresAt: string; createdAt: string; attach?: ApprovalAttach };

const KEY = ["ai-connector", "approvals"] as const;

/** Minutes left before an item is void, never below zero. */
export function minutesLeft(expiresAt: string, now: number): number {
  const t = Date.parse(expiresAt);
  return Number.isNaN(t) ? 0 : Math.max(0, Math.ceil((t - now) / 60_000));
}

/**
 * High-risk AI changes waiting on the signed-in person (owner decision 2026-12-14): each shows its before -> after
 * in full, and the person's own Approve click runs it once; Reject or expiry voids it.
 */
export function AiApprovals({ focus }: { focus: boolean }) {
  const qc = useQueryClient();
  const [done, setDone] = useState<string | null>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api.get<{ items: ApprovalItem[] }>("/api/mcp-admin/me/approvals", { signal }),
    refetchInterval: 15_000,
  });
  const decide = useMutation({
    mutationFn: async ({ id, decision, attach }: { id: string; decision: "approve" | "reject"; attach?: ApprovalAttach }) => {
      const pdfBase64 = decision === "approve" && attach ? await approvalPdf(attach) : undefined;
      const url = `/api/mcp-admin/me/approvals/${encodeURIComponent(id)}/${decision}`;
      return pdfBase64 ? api.post<{ ok: boolean; done: boolean; message: string }>(url, { pdfBase64 }) : api.post<{ ok: boolean; done: boolean; message: string }>(url);
    },
    onSuccess: (r) => setDone(r.message),
    onError: writeFailedAs("That AI change was not approved"),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const items = q.data?.items ?? [];
  if (!focus && items.length === 0 && !done) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface" aria-labelledby="ai-approvals-title">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <ShieldAlert size={18} className="text-err" aria-hidden="true" />
        <h2 id="ai-approvals-title" className="text-sm font-semibold text-ink">
          High-risk AI changes waiting for you
        </h2>
      </div>
      {done && (
        <p role="status" className="border-b border-border px-4 py-3 text-sm text-ink sm:px-5">
          {done}
        </p>
      )}
      {q.isError && (
        <p role="alert" className="px-4 py-3 text-sm text-err sm:px-5">
          {q.error instanceof Error ? q.error.message : "The list could not be loaded."}
        </p>
      )}
      {items.length === 0 && !q.isError ? (
        <p className="px-4 py-3 text-sm text-ink-secondary sm:px-5">{q.isLoading ? "Loading..." : "Nothing is waiting. An item expires 10 minutes after the AI proposed it."}</p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((it) => (
            <li key={it.id} className="space-y-3 px-4 py-3 sm:px-5">
              <pre className="whitespace-pre-wrap break-words font-sans text-sm text-ink">{it.summary}</pre>
              <p className="text-xs text-ink-muted">Expires in {minutesLeft(it.expiresAt, Date.now())} min. Approve runs it once, as you.</p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: it.id, decision: "approve", attach: it.attach })}>
                  Approve
                </Button>
                <Button variant="secondary" disabled={decide.isPending} onClick={() => decide.mutate({ id: it.id, decision: "reject" })}>
                  Reject
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
