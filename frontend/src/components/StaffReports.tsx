import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { getActiveCompanyId } from "../lib/activeCompany";
import { relativeTime } from "../lib/utils";

type Report = {
  id: number;
  surface: "project_chat" | "assistant";
  target_kind: "message" | "person";
  project_id: number | null;
  reason_label: string;
  note: string | null;
  excerpt: string | null;
  created_at: string;
  handled_at: string | null;
  reported_name: string | null;
  reporter_name: string | null;
};

const BUTTON = "rounded-md border border-border px-3 py-2 text-[12.5px] text-ink-secondary disabled:opacity-50";

const what = (r: Report) =>
  r.surface === "assistant" ? "AI answer" : r.target_kind === "person" ? "Person, in a project chat" : "Project chat message";

/** The reports staff sent, for the people who manage users; computer (Team) and phone. */
export function StaffReports() {
  const qc = useQueryClient();
  const queryKey = ["staff-reports", getActiveCompanyId()];
  const list = useQuery({ queryKey, queryFn: () => api.get<{ data: Report[] }>("/api/content-reports") });
  const [failed, setFailed] = useState<string | null>(null);
  const done = useMutation({
    mutationFn: ({ id, remove }: { id: number; remove: boolean }) => api.post(`/api/content-reports/${id}/done`, { remove }),
    onMutate: () => setFailed(null),
    onSuccess: () => qc.invalidateQueries({ queryKey }),
    onError: (e) => setFailed(e instanceof Error ? e.message : "That did not work. Try again."),
  });

  if (list.isLoading) return <p className="p-4 text-[13px] text-ink-muted">Loading…</p>;
  if (list.error) return <p role="alert" className="p-4 text-[13px] text-err">The reports could not be loaded. {list.error.message}</p>;
  const rows = list.data?.data ?? [];
  if (rows.length === 0) return <p className="p-4 text-[13px] text-ink-muted">No reports.</p>;

  return (
    <div className="flex flex-col gap-3">
      {failed && <p role="alert" className="text-[13px] text-err">{failed}</p>}
      {rows.map((r) => (
        <article key={r.id} className="rounded-lg border border-border bg-surface p-3 text-[13px] text-ink">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong>{r.reason_label}</strong>
            <span className="text-[11.5px] text-ink-muted">{relativeTime(r.created_at)}</span>
          </div>
          <p className="mt-1 text-[12px] text-ink-secondary">
            {what(r)}
            {r.reported_name ? ` · About ${r.reported_name}` : ""}
            {` · Sent by ${r.reporter_name ?? "Unknown"}`}
          </p>
          {r.excerpt && <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-surface-dim p-2">{r.excerpt}</p>}
          {r.note && <p className="mt-2 whitespace-pre-wrap break-words">Note: {r.note}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {r.project_id != null && <a className={BUTTON} href={`/projects/${r.project_id}`}>Open the project</a>}
            {r.handled_at ? (
              <span className="text-[12px] text-ink-muted">Done</span>
            ) : (
              <>
                {r.surface === "project_chat" && (
                  <button type="button" className={BUTTON} disabled={done.isPending} onClick={() => done.mutate({ id: r.id, remove: true })}>
                    Remove message
                  </button>
                )}
                <button type="button" className={BUTTON} disabled={done.isPending} onClick={() => done.mutate({ id: r.id, remove: false })}>
                  Mark done
                </button>
              </>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}
