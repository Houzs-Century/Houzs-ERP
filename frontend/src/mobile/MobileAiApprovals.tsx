import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { APPROVAL_FILTERS, bulkText, leftText, useAiApprovals, useDelegatedApprovals, whenText, type ApprovalFilter, type ApprovalItem } from "../pages/AiConnectorApprovals";

const STATE: Record<ApprovalItem["state"], { text: string; cls: string }> = {
  waiting: { text: "Waiting", cls: "b-amber" },
  done: { text: "Done", cls: "b-green" },
  failed: { text: "ERP refused", cls: "b-red" },
  rejected: { text: "Rejected", cls: "b-grey" },
  expired: { text: "Expired", cls: "b-grey" },
};

const EMPTY: Record<ApprovalFilter, string> = {
  waiting: "Nothing is waiting for your Approve.",
  done: "No approved changes in the last 30 days.",
  rejected: "No rejected changes in the last 30 days.",
  expired: "Nothing expired in the last 30 days.",
};

function Card({ it, busy, onDecide, now }: { it: ApprovalItem; busy: boolean; onDecide: (d: "approve" | "reject") => void; now: number }) {
  const st = STATE[it.state];
  return (
    <div className="card" style={{ marginBottom: 10 }}>
      <div className="card-b">
        <div style={{ fontSize: 14, fontWeight: 700, color: "var(--ink)", overflowWrap: "anywhere" }}>{it.title}</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
          <span className={`badge ${st.cls}`}>{st.text}</span>
          {it.tier === "high" && <span className="badge b-red">High-risk</span>}
          {it.module && <span className="badge b-grey">{it.module}</span>}
          {it.company && <span className="badge b-grey">{it.company}</span>}
          {it.forOwner && <span className="badge b-brand">For {it.forOwner.name}</span>}
        </div>
        {it.pairs.map((p) => (
          <div key={p.field} style={{ borderTop: "1px solid var(--line2)", marginTop: 8, paddingTop: 6, fontSize: 12.5 }}>
            <div style={{ color: "var(--mut2)", fontWeight: 700 }}>{p.field}</div>
            <div style={{ color: "var(--mut)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>Before: {p.before}</div>
            <div style={{ color: "var(--ink)", fontWeight: 700, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>After: {p.after}</div>
          </div>
        ))}
        {it.blocked && <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--mut)" }}>You can&apos;t approve this: the ERP requires {it.blocked}, which you don&apos;t hold. Its values are not shown to you. You can still reject it.</div>}
        {it.lines.length > 0 && <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--mut)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{it.lines.join("\n")}</div>}
        {it.state === "waiting" ? (
          <>
            <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--mut2)" }}>Expires in {leftText(it.expiresAt, now)}. Approve runs it once, as you.</div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              {!it.blocked && (
                <button type="button" className="btn" style={{ padding: 11 }} disabled={busy} onClick={() => onDecide("approve")}>
                  Approve
                </button>
              )}
              <button type="button" className="btn-danger" disabled={busy} onClick={() => onDecide("reject")}>
                Reject
              </button>
            </div>
          </>
        ) : (
          <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--mut2)" }}>
            Proposed {whenText(it.createdAt)}
            {it.decidedAt ? ` · decided ${whenText(it.decidedAt)}` : ""}
            {it.result ? ` · ${it.result}` : ""}
          </div>
        )}
      </div>
    </div>
  );
}

/** The phone page of the person's high-risk AI changes: the same list, filters and Approve / Reject as the desktop section. */
export function MobileAiApprovals({ onBack }: { onBack: () => void }) {
  const [filter, setFilter] = useState<ApprovalFilter>("waiting");
  const { q, items, counts, done, decide, bulk } = useAiApprovals(filter);
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  const delegated = useDelegatedApprovals();
  const waitingIds = filter === "waiting" ? items.filter((it) => it.state === "waiting").map((it) => it.id) : [];
  const busy = decide.isPending || bulk.isPending;
  const now = Date.now();
  return (
    <div className="hz-m" style={{ position: "relative", display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <div>
            <button onClick={onBack} className="back" style={{ marginBottom: 4 }}>
              <span className="chev">‹</span> Back
            </button>
            <div className="eyebrow">AI Connector</div>
            <div className="scr-title">AI Approvals</div>
          </div>
        </div>
      </header>
      <div className="scroll" style={{ padding: "10px 14px 24px" }}>
        <div role="tablist" aria-label="Show" style={{ display: "flex", gap: 6, overflowX: "auto", marginBottom: 10 }}>
          {APPROVAL_FILTERS.map((f) => (
            <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={`chip${filter === f.key ? " on" : ""}`} onClick={() => setFilter(f.key)}>
              {f.label} ({counts[f.key]})
            </button>
          ))}
        </div>
        {waitingIds.length > 1 &&
          (asking ? (
            <div role="alertdialog" aria-label="Confirm" className="card" style={{ padding: 11, marginBottom: 10 }}>
              <div style={{ fontSize: 12.5, color: "var(--ink)" }}>{bulkText(asking, waitingIds.length)}</div>
              <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className={asking === "approve" ? "btn" : "btn-danger"}
                  style={asking === "approve" ? { padding: 11 } : undefined}
                  disabled={busy}
                  onClick={() => {
                    bulk.mutate({ ids: waitingIds, decision: asking });
                    setAsking(null);
                  }}
                >
                  {asking === "approve" ? `Yes, approve ${waitingIds.length}` : `Yes, reject ${waitingIds.length}`}
                </button>
                <button type="button" className="btn-ghost" onClick={() => setAsking(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
              <button type="button" className="btn-ghost" style={{ height: 40, fontSize: 13 }} disabled={busy} onClick={() => setAsking("approve")}>
                Approve all ({waitingIds.length})
              </button>
              <button type="button" className="btn-danger" style={{ height: 40, fontSize: 13 }} disabled={busy} onClick={() => setAsking("reject")}>
                Reject all ({waitingIds.length})
              </button>
            </div>
          ))}
        {done && (
          <div role="status" className="card" style={{ padding: 11, fontSize: 12.5, marginBottom: 10 }}>
            {done}
          </div>
        )}
        {q.isError && (
          <div role="alert" style={{ color: "var(--red)", fontSize: 12.5, marginBottom: 10 }}>
            {q.error instanceof Error ? q.error.message : "The list could not be loaded."}
          </div>
        )}
        {items.length === 0 && !q.isError ? (
          <div className="empty">
            <ShieldAlert size={28} aria-hidden="true" />
            <div className="empty-t">{q.isLoading ? "Loading..." : EMPTY[filter]}</div>
          </div>
        ) : (
          items.map((it) => <Card key={it.id} it={it} now={now} busy={busy} onDecide={(d) => decide.mutate({ id: it.id, decision: d, attach: it.attach })} />)
        )}
        {filter === "waiting" && delegated.items.length > 0 && (
          <>
            <div className="card-t" style={{ margin: "14px 0 8px" }}>
              Waiting for people you approve for
            </div>
            {delegated.done && (
              <div role="status" className="card" style={{ padding: 11, fontSize: 12.5, marginBottom: 10 }}>
                {delegated.done}
              </div>
            )}
            {delegated.items.map((it) => (
              <Card key={it.id} it={it} now={now} busy={delegated.decide.isPending} onDecide={(d) => delegated.decide.mutate({ id: it.id, decision: d })} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}
