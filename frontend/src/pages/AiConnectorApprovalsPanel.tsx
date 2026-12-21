import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserCheck } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { DateField } from "../vendor/scm/components/DateField";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";
import type { AiConnectorViewer } from "./AiConnectorSlots";
import { whenText } from "./AiConnectorApprovals";
import { AiConnectorChanges } from "./AiConnectorChanges";
import { AiConnectorEveryone } from "./AiConnectorEveryone";
import { AiChanges } from "./AiConnectorUndo";

type Active = { id: string; delegateId: number; delegateName: string; endsAt: string; note: string; startsAt: string };
type ForOther = { ownerId: number; ownerName: string; endsAt: string; note: string };
type Decision = { actionId: string; delegateName: string; decision: string; ok: boolean; title: string; note: string; at: string };
type Answer = { active: Active | null; forOthers: ForOther[]; decisions: Decision[] };

const KEY = ["ai-connector", "delegation"] as const;
const MAX_DAYS = 30;

/** Today and the last pickable day (30 days ahead), YYYY-MM-DD in Malaysia time. */
export function dayRange(now: number): { min: string; max: string } {
  const myt = (ms: number) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
  return { min: myt(now), max: myt(now + MAX_DAYS * 86_400_000) };
}

/** "2026/12/17" for the last day of a hand-over (endsAt is the next midnight, Malaysia time). */
export function lastDayText(endsAt: string): string {
  const t = Date.parse(endsAt);
  return Number.isNaN(t) ? "" : fmtDate(t - 1);
}

function StartForm({ onDone }: { onDone: () => void }) {
  const range = dayRange(Date.now());
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<{ id: number; name: string } | null>(null);
  const [until, setUntil] = useState(range.min);
  const [note, setNote] = useState("");
  const list = useQuery({
    queryKey: [...KEY, "colleagues", q],
    queryFn: ({ signal }) => api.get<{ colleagues: { id: number; name: string }[] }>(`/api/mcp-admin/me/delegation/colleagues?q=${encodeURIComponent(q)}`, { signal }),
    enabled: !pick,
  });
  const start = useMutation({
    mutationFn: () => api.post<{ ok: boolean }>("/api/mcp-admin/me/delegation", { delegateId: pick?.id, until, note }),
    onSuccess: onDone,
    onError: writeFailedAs("The hand-over was not started"),
  });
  return (
    <div className="space-y-3">
      {pick ? (
        <p className="text-sm text-ink">
          Colleague: <span className="font-medium">{pick.name}</span>{" "}
          <button type="button" className="text-xs text-accent underline" onClick={() => setPick(null)}>
            change
          </button>
        </p>
      ) : (
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-ink-secondary" htmlFor="ai-deleg-q">
            Colleague (with AI Connector access)
          </label>
          <input id="ai-deleg-q" className="w-full rounded-md border border-border bg-surface px-3 py-1.5 text-sm" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="max-h-40 overflow-y-auto rounded-md border border-border">
            {(list.data?.colleagues ?? []).map((p) => (
              <li key={p.id}>
                <button type="button" className="w-full px-3 py-1.5 text-left text-sm hover:bg-surface-dim" onClick={() => setPick(p)}>
                  {p.name}
                </button>
              </li>
            ))}
            {list.data?.colleagues.length === 0 && <li className="px-3 py-1.5 text-xs text-ink-muted">No one found.</li>}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <div className="text-xs font-medium text-ink-secondary">
          <span className="mb-1 block">Last day</span>
          <DateField aria-label="Last day" min={range.min} max={range.max} value={until} onChange={setUntil} />
        </div>
        <label className="min-w-[12rem] flex-1 text-xs font-medium text-ink-secondary">
          Note (optional)
          <input className="mt-1 block w-full rounded-md border border-border bg-surface px-2 py-1 text-sm" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <Button disabled={!pick || start.isPending} onClick={() => start.mutate()}>
        Start
      </Button>
    </div>
  );
}

function Delegation({ viewer }: { viewer: AiConnectorViewer }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const superAdmin = viewer.isAdmin && can("*");
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: KEY, queryFn: ({ signal }) => api.get<Answer>("/api/mcp-admin/me/delegation", { signal }), enabled: viewer.allowed });
  const stop = useMutation({
    mutationFn: (id: string) => api.post<{ ok: boolean }>(`/api/mcp-admin/me/delegation/${encodeURIComponent(id)}/stop`),
    onError: writeFailedAs("The hand-over was not stopped"),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["ai-connector"] }),
  });
  if (!viewer.allowed || !q.data)
    return superAdmin ? (
      <>
        <AiConnectorEveryone />
        <AiConnectorChanges />
      </>
    ) : null;
  const { active, forOthers, decisions } = q.data;
  const panel = (
    <section className="overflow-hidden rounded-xl border border-border bg-surface" aria-labelledby="ai-deleg-title">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <UserCheck size={18} className="text-accent" aria-hidden="true" />
        <h2 id="ai-deleg-title" className="text-sm font-semibold text-ink">
          Away? Let someone approve for you
        </h2>
      </div>
      <div className="space-y-3 px-4 py-3 sm:px-5">
        {active ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent" caseless>
              {active.delegateName} approves for you until {lastDayText(active.endsAt)}
            </Badge>
            <Button variant="danger" disabled={stop.isPending} onClick={() => stop.mutate(active.id)}>
              Stop
            </Button>
            {active.note && <p className="w-full text-xs text-ink-muted">Note: {active.note}</p>}
          </div>
        ) : open ? (
          <StartForm
            onDone={() => {
              setOpen(false);
              void qc.invalidateQueries({ queryKey: KEY });
            }}
          />
        ) : (
          <div className="space-y-2">
            <p className="text-sm text-ink-secondary">A colleague sees your waiting high-risk AI changes and may Approve or Reject them in their own name and permissions, until the day you pick. Payroll, pay and payment vouchers always wait for you.</p>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Pick a colleague
            </Button>
          </div>
        )}
        {forOthers.length > 0 && (
          <p className="text-xs text-ink-secondary">
            You approve for: {forOthers.map((f) => `${f.ownerName} (until ${lastDayText(f.endsAt)})`).join(", ")}. Their changes are under Waiting above.
          </p>
        )}
        {decisions.length > 0 && (
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Decided for you (30 days)</h3>
            <ul className="mt-1 space-y-1 text-xs text-ink-secondary">
              {decisions.map((d) => (
                <li key={`${d.actionId}-${d.at}`}>
                  {whenText(d.at)} · {d.delegateName} {d.decision === "approve" ? (d.ok ? "approved" : "tried to approve") : "rejected"}: {d.title}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
  return (
    <>
      {panel}
      {superAdmin && <AiConnectorEveryone />}
      <AiConnectorChanges />
    </>
  );
}

/**
 * "Away? Let someone approve for you" (owner 2026-12-17): hand your waiting high-risk AI changes to one colleague
 * until a day at most 30 days ahead; the chip shows who and until when, with Stop. Payroll, pay and payment vouchers
 * always wait for you.
 * Below it, the AI changes of the last 30 days, with Undo (#6628).
 */
export function AiConnectorApprovalsPanel({ viewer }: { viewer: AiConnectorViewer }) {
  return (
    <>
      <Delegation viewer={viewer} />
      {viewer.allowed && <AiChanges all={viewer.isAdmin} />}
    </>
  );
}
