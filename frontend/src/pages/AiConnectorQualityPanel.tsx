import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { formatDateTime } from "../lib/utils";
import type { AiConnectorViewer } from "./AiConnectorSlots";

export type WrongAnswer = { id: string; at: string; staffId: string; name: string; kind: string; metricId: string; question: string; mcpValue: string; staffValue: string; status: string; ticket: string };

const CARD = "rounded-xl border border-border bg-surface";

/** How a wrong-answer report's IT ticket stands, in words. */
export function wrongStatus(w: Pick<WrongAnswer, "status" | "ticket">): string {
  if (w.ticket) return `IT ticket ${w.ticket}`;
  if (w.status === "hub_not_configured") return "Not sent: IT Support is not connected";
  if (w.status === "hub_failed") return "Not sent: IT Support did not answer";
  return w.status || "Recorded";
}

/** Activity > Wrong answers: what staff told the AI was wrong, the AI's number, theirs, and the IT ticket it became. Staff see their own (the server scopes the rows); who filed each report shows only to an admin. */
export function WrongAnswers({ viewer }: { viewer: AiConnectorViewer }) {
  const [rows, setRows] = useState<WrongAnswer[] | null>(null);
  const [everyone, setEveryone] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!viewer.allowed && !viewer.isAdmin) return;
    const ctl = new AbortController();
    api
      .get<{ everyone: boolean; rows: WrongAnswer[] }>("/api/mcp-admin/wrong-answers", { signal: ctl.signal })
      .then((d) => {
        setRows(d.rows);
        setEveryone(viewer.isAdmin && d.everyone);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setFailed(true);
      });
    return () => ctl.abort();
  }, [viewer.allowed, viewer.isAdmin]);
  if (!viewer.allowed && !viewer.isAdmin) return null;
  return (
    <section className={CARD} aria-labelledby="ai-wrong-answers">
      <div className="flex flex-wrap items-baseline gap-2 px-4 py-3 sm:px-5">
        <h2 id="ai-wrong-answers" className="flex-1 text-base font-bold text-ink">Wrong answers reported</h2>
        <span className="text-[13px] text-ink-secondary">Tell Claude &quot;that&apos;s wrong&quot; and it opens an IT Support ticket. {everyone ? "Everyone's reports." : "Your own reports."}</span>
      </div>
      {failed && <p role="alert" className="border-t border-border px-4 py-3 text-sm text-err sm:px-5">Could not load the reports. Refresh to try again.</p>}
      {!failed && !rows && <p className="border-t border-border px-4 py-3 text-sm text-ink-secondary sm:px-5">Loading…</p>}
      {rows && rows.length === 0 && <p className="border-t border-border px-4 py-3 text-sm text-ink-secondary sm:px-5">No wrong answers reported.</p>}
      {(rows ?? []).map((w) => (
        <div key={w.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 border-t border-border px-4 py-3 text-sm sm:px-5">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-ink">{w.question || w.metricId || "(no question recorded)"}</p>
            <p className="text-[13px] text-ink-secondary">
              AI said <span className="font-semibold">{w.mcpValue || "?"}</span>, the ERP shows <span className="font-semibold">{w.staffValue || "?"}</span>
              {everyone && w.name ? ` · ${w.name}` : ""} · {formatDateTime(w.at)}
            </p>
          </div>
          <span className="rounded-md bg-surface-2 px-2 py-0.5 text-xs font-semibold text-ink-secondary">
            {w.ticket ? <Link to={`/it-support?request=${encodeURIComponent(w.ticket)}`} className="underline">{wrongStatus(w)}</Link> : wrongStatus(w)}
          </span>
        </div>
      ))}
    </section>
  );
}

/** System › AI Connector panel of the quality work area, mounted for every signed-in person: each part gates itself, and admin-only parts render only for viewer.isAdmin. */
export function AiConnectorQualityPanel({ viewer }: { viewer: AiConnectorViewer }) {
  return <WrongAnswers viewer={viewer} />;
}
