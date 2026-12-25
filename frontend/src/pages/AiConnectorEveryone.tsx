import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import { writeFailedAs } from "../vendor/scm/lib/mutation-error";
import {
  ApprovalBody,
  leftText,
  OPEN_UP_TO,
  whenText,
  type ApprovalItem,
} from "./AiConnectorApprovals";

/** One person's high-risk AI change in the Super Admin's Everyone view. */
export type EveryoneItem = ApprovalItem & {
  ownerId: number;
  ownerName: string;
  decidedBy: string;
  decidedAs: "person" | "stand-in" | "super-admin" | "";
};

type Answer = { items: EveryoneItem[]; me: number };
const KEY = ["ai-connector", "approvals", "everyone"] as const;

/** "Approved by ZZTEST Mei (stand-in)" and the like; "" while it waits or after it expired. */
export function decidedText(it: EveryoneItem): string {
  if (!it.decidedAs)
    return it.state === "expired" ? "Expired without a decision." : "";
  const verb =
    it.state === "rejected"
      ? it.decidedAs === "super-admin"
        ? "Stopped"
        : "Rejected"
      : "Approved";
  const as =
    it.decidedAs === "stand-in"
      ? " (stand-in)"
      : it.decidedAs === "super-admin"
        ? " (Super Admin)"
        : "";
  return `${verb} by ${it.decidedBy}${as}${it.decidedAt ? `, ${whenText(it.decidedAt)}` : ""}.`;
}

function EveryoneCard({
  it,
  mine,
  now,
  busy,
  startOpen,
  onStop,
}: {
  it: EveryoneItem;
  mine: boolean;
  now: number;
  busy: boolean;
  startOpen: boolean;
  onStop: () => void;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="space-y-3">
      <p className="text-xs font-medium text-ink-secondary">{it.ownerName}</p>
      <ApprovalBody it={it} startOpen={startOpen} />
      {it.state === "waiting" ? (
        mine ? (
          <p className="text-xs text-ink-muted">
            Your own change: decide it in your list above.
          </p>
        ) : asking ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink">
              Stop it? Nothing runs and {it.ownerName} is told.
            </span>
            <Button variant="danger" disabled={busy} onClick={onStop}>
              Yes, stop it
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setAsking(false)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-ink-muted">
              Waiting for {it.ownerName}. Expires in{" "}
              {leftText(it.expiresAt, now)}.
            </span>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setAsking(true)}
            >
              Stop
            </Button>
          </div>
        )
      ) : (
        <p className="text-xs text-ink-muted">{decidedText(it)}</p>
      )}
    </div>
  );
}

/**
 * Super Admin only (the server answers 403 to anyone else and this renders nothing): every person's high-risk AI
 * changes of the last 7 days. A waiting change of someone else can be stopped, never approved; no bulk here.
 */
export function AiConnectorEveryone() {
  const qc = useQueryClient();
  const [waitingOnly, setWaitingOnly] = useState(true);
  const [done, setDone] = useState<string | null>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) =>
      api.get<Answer>("/api/mcp-admin/me/approvals/everyone", { signal }),
    retry: false,
    refetchInterval: 30_000,
  });
  const stop = useMutation({
    mutationFn: (it: EveryoneItem) =>
      api.post<{ ok: boolean }>(
        `/api/mcp-admin/me/approvals/everyone/${encodeURIComponent(it.id)}/stop`,
      ),
    onSuccess: (_r, it) =>
      setDone(`Stopped. ${it.ownerName} was told; nothing was changed.`),
    onError: writeFailedAs("That change was not stopped"),
    onSettled: () =>
      void qc.invalidateQueries({ queryKey: ["ai-connector", "approvals"] }),
  });
  if (!q.data) return null;
  const all = q.data.items;
  const items = waitingOnly ? all.filter((i) => i.state === "waiting") : all;
  const now = Date.now();
  const chip = (on: boolean, label: string, onClick: () => void) => (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1 text-xs",
        on
          ? "border-accent bg-accent/10 text-accent"
          : "border-border text-ink-secondary",
      )}
    >
      {label}
    </button>
  );
  return (
    <section
      className="overflow-hidden rounded-xl border border-border bg-surface"
      aria-labelledby="ai-everyone-title"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
        <Users size={18} className="text-accent" aria-hidden="true" />
        <h2 id="ai-everyone-title" className="text-sm font-semibold text-ink">
          Everyone&apos;s high-risk AI changes
        </h2>
      </div>
      <p
        role="note"
        className="border-b border-border bg-surface-dim px-4 py-2 text-xs text-ink-secondary sm:px-5"
      >
        Super Admin view, last 7 days. You can stop someone else&apos;s waiting
        change before it runs. You can never approve it for them.
      </p>
      <div role="tablist" className="flex gap-2 px-4 pt-3 sm:px-5">
        {chip(
          waitingOnly,
          `Waiting (${all.filter((i) => i.state === "waiting").length})`,
          () => setWaitingOnly(true),
        )}
        {chip(!waitingOnly, `All (${all.length})`, () => setWaitingOnly(false))}
      </div>
      {done && (
        <p role="status" className="px-4 pt-2 text-sm text-ink sm:px-5">
          {done}
        </p>
      )}
      {items.length === 0 ? (
        <p className="px-4 py-4 text-sm text-ink-muted sm:px-5">
          {waitingOnly
            ? "Nobody has a high-risk AI change waiting."
            : "No high-risk AI changes in the last 7 days."}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((it) => (
            <li key={it.id} className="px-4 py-3 sm:px-5">
              <EveryoneCard
                it={it}
                mine={it.ownerId === q.data.me}
                now={now}
                busy={stop.isPending}
                startOpen={items.length <= OPEN_UP_TO}
                onStop={() => stop.mutate(it)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
