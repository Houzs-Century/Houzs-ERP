import { useState } from "react";
import { ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import {
  APPROVAL_FILTERS,
  bulkText,
  leftText,
  ModuleFilter,
  OPEN_UP_TO,
  PAIRS_SHOWN,
  rowProblems,
  NEW_RECORD,
  summaryLines,
  useAiApprovals,
  useApprovalView,
  useDelegatedApprovals,
  whenText,
  type ApprovalFilter,
  type ApprovalItem,
  type ApprovalListView,
} from "../pages/AiConnectorApprovals";
import { ApprovalOrders } from "../pages/ApprovalOrders";
import { MobileConnectedApps } from "./MobileConnectedApps";
import { ApprovalPhoto } from "../pages/ApprovalPhoto";
import { downloadBulkExcel } from "../pages/aiApprovalExcel";
import { fieldText, moduleText, noteLines, outcomeBadge, plainText, resultText, valueText } from "../pages/aiApprovalWords";
import { noteFor, useAiApprovalRun, type AiApprovalRun } from "../pages/useAiApprovalRun";

const STATE: Record<ApprovalItem["state"], { text: string; cls: string }> = {
  waiting: { text: "Waiting", cls: "b-amber" },
  running: { text: "Running", cls: "b-brand" },
  stopped: { text: "Stopped part way", cls: "b-red" },
  done: { text: "Done", cls: "b-green" },
  failed: { text: "Approved, but not done", cls: "b-red" },
  check: { text: "Not known, check in ERP", cls: "b-red" },
  rejected: { text: "Rejected", cls: "b-grey" },
  expired: { text: "Expired", cls: "b-grey" },
};

const SMALL = { fontSize: 11.5, color: "var(--mut)" } as const;
const HALF = { height: 40, fontSize: 13 } as const;

const EMPTY: Record<ApprovalFilter, string> = {
  waiting: "Nothing is waiting for your Approve.",
  done: "No approved changes in the last 30 days.",
  rejected: "No rejected changes in the last 30 days.",
  expired: "Nothing expired in the last 30 days.",
};

function Details({ it }: { it: ApprovalItem }) {
  const [all, setAll] = useState(false);
  const pairs = it.orders ? [] : all ? it.pairs : it.pairs.slice(0, PAIRS_SHOWN);
  const problems = rowProblems(it);
  const notes = noteLines(it.lines, it.company);
  return (
    <>
      {it.file && (
        <div style={{ marginTop: 8 }}>
          <ApprovalPhoto it={it} />
        </div>
      )}
      {it.orders && (
        <div style={{ marginTop: 10 }}>
          <ApprovalOrders orders={it.orders} />
        </div>
      )}
      {pairs.map((p, i) => (
        <div key={i} style={{ borderTop: "1px solid var(--line2)", marginTop: 8, paddingTop: 6, fontSize: 12.5 }}>
          <div style={{ color: "var(--mut2)", fontWeight: 700, overflowWrap: "anywhere" }}>{fieldText(p.field)}</div>
          {p.before !== NEW_RECORD && <div style={{ color: "var(--mut)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>Before: {valueText(p.field, p.before)}</div>}
          <div style={{ color: "var(--ink)", fontWeight: 700, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {p.before === NEW_RECORD ? "" : "After: "}
            {valueText(p.field, p.after)}
          </div>
        </div>
      ))}
      {!it.orders && pairs.length < it.pairs.length && (
        <button type="button" className="btn-ghost" style={{ ...HALF, marginTop: 8 }} onClick={() => setAll(true)}>
          Show all {it.pairs.length} changes
        </button>
      )}
      {problems.length > 0 && <div style={{ ...SMALL, marginTop: 8, color: "var(--red)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{problems.join("\n")}</div>}
      {notes.length > 0 && <div style={{ ...SMALL, marginTop: 8, maxHeight: 288, overflowY: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{notes.join("\n")}</div>}
    </>
  );
}

function Card({ it, run, now, startOpen, tick }: { it: ApprovalItem; run: AiApprovalRun; now: number; startOpen: boolean; tick?: { on: boolean; toggle: () => void } }) {
  const [clicked, setClicked] = useState<boolean | null>(null);
  const [typed, setTyped] = useState("");
  const typedOk = !it.typed || new RegExp(it.typed.rule).test(typed);
  const open = clicked ?? startOpen;
  const badge = outcomeBadge(it.state, it.result);
  const st = badge ? { text: badge, cls: badge === "Approved, but not done" ? "b-red" : "b-amber" } : STATE[it.state];
  const Chevron = open ? ChevronDown : ChevronRight;
  const lines = summaryLines(it);
  const own = !it.forOwner;
  const note = noteFor(run, it.id);
  const result = resultText(it.result, it.state === "done");
  return (
    <div className="card" style={{ marginBottom: 10 }}>
      <div className="card-b">
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          {tick && <input type="checkbox" aria-label={`Select ${it.title}`} checked={tick.on} onChange={tick.toggle} style={{ width: 20, height: 20, flex: "none", accentColor: "var(--brand)" }} />}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setClicked(!open)}
            style={{ display: "flex", flex: 1, minWidth: 0, gap: 6, justifyContent: "space-between", background: "none", border: "none", padding: 0, textAlign: "left", fontFamily: "inherit", fontSize: 14, fontWeight: 700, color: "var(--ink)", cursor: "pointer" }}
          >
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{plainText(it.title)}</span>
            <Chevron size={18} style={{ flex: "none", color: "var(--mut2)" }} aria-hidden="true" />
          </button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
          <span className={`badge ${st.cls}`}>{st.text}</span>
          {it.tier === "high" && <span className="badge b-red">High-risk</span>}
          {it.bulk?.job && <span className="badge b-brand">One piece of work, {it.bulk.total} step{it.bulk.total === 1 ? "" : "s"}</span>}
          {it.module && <span className="badge b-grey">{moduleText(it.module)}</span>}
          {it.company && <span className="badge b-grey">{it.company}</span>}
          {it.forOwner && <span className="badge b-brand">For {it.forOwner.name}</span>}
        </div>
        {(!open || it.bulk) &&
          lines.map((l, i) => (
            <div key={i} className="line-clamp-3" style={{ ...SMALL, marginTop: i ? 2 : 8, fontSize: 13, color: "var(--ink)", overflowWrap: "anywhere" }}>
              {l}
            </div>
          ))}
        {it.blocked && <div style={{ ...SMALL, marginTop: 8 }}>You can&apos;t approve this: it needs {it.blocked}, which you don&apos;t have. Its values are not shown to you. You can still reject it.</div>}
        {open && <Details it={it} />}
        {note && <div style={{ ...SMALL, marginTop: 8, fontWeight: 700, whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: run.working ? "var(--ink)" : "var(--red)" }}>{plainText(note)}</div>}
        {it.state === "waiting" ? (
          <>
            <div style={{ ...SMALL, marginTop: 8, color: "var(--mut2)" }}>Expires in {leftText(it.expiresAt, now)}. Approve runs it once, as you.</div>
            {it.typed && (
              <label style={{ display: "block", marginTop: 8 }}>
                <span style={{ ...SMALL, fontWeight: 700 }}>{it.typed.label}, typed by you</span>
                <input type="password" inputMode={it.typed.rule.includes("0-9") ? "numeric" : "text"} autoComplete="new-password" value={typed} onChange={(e) => setTyped(e.target.value)} className="fld-i" style={{ marginTop: 4 }} />
                <span style={{ ...SMALL, color: "var(--mut2)" }}>The AI never sees it, and it is not kept here.</span>
              </label>
            )}
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              {!it.blocked && (
                <button type="button" className="btn" style={{ padding: 11 }} disabled={run.busy || !typedOk} onClick={() => void run.decide(it, "approve", typed || undefined)}>
                  Approve
                </button>
              )}
              <button type="button" className="btn-danger" disabled={run.busy} onClick={() => void run.decide(it, "reject")}>
                Reject
              </button>
            </div>
          </>
        ) : (
          <div style={{ ...SMALL, marginTop: 8, color: "var(--mut2)" }}>
            Proposed {whenText(it.createdAt)}
            {it.decidedAt ? ` · decided ${whenText(it.decidedAt)}` : ""}
            {result ? ` · ${result}` : ""}
            {it.retriedAs ? " · sent again as a new change" : ""}
          </div>
        )}
        {own && it.canContinue && (
          <button type="button" className="btn" style={{ padding: 11, marginTop: 10 }} disabled={run.busy} onClick={() => void run.resume(it.id)}>
            Continue ({it.bulk?.left ?? 0} left)
          </button>
        )}
        {own && it.canRetry && (
          <button type="button" className="btn-ghost" style={{ ...HALF, marginTop: 10 }} disabled={run.busy} onClick={() => void run.retry([it])}>
            Retry
          </button>
        )}
        {it.bulk && it.pairs.length > 0 && (
          <button type="button" className="btn-ghost" style={{ ...HALF, marginTop: 10 }} onClick={() => void downloadBulkExcel(it)}>
            Download Excel
          </button>
        )}
      </div>
    </div>
  );
}

function BulkBar({ view, run }: { view: ApprovalListView; run: AiApprovalRun }) {
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  if (view.selectable.length < 2) return null;
  const n = view.target.length;
  const which = view.selected.length ? "selected" : "all";
  if (asking)
    return (
      <div role="alertdialog" aria-label="Confirm" className="card" style={{ padding: 11, marginBottom: 10 }}>
        <div style={{ fontSize: 12.5, color: "var(--ink)" }}>{bulkText(asking, n)}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <button
            type="button"
            className={asking === "approve" ? "btn" : "btn-danger"}
            style={asking === "approve" ? { padding: 11 } : undefined}
            disabled={run.busy}
            onClick={() => {
              void run.decideMany(view.target, asking);
              view.clear();
              setAsking(null);
            }}
          >
            {asking === "approve" ? `Yes, approve ${n}` : `Yes, reject ${n}`}
          </button>
          <button type="button" className="btn-ghost" onClick={() => setAsking(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  return (
    <div style={{ marginBottom: 10 }}>
      <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 40, fontSize: 13, color: "var(--ink)" }}>
        <input
          type="checkbox"
          checked={view.allState === "all"}
          ref={(el) => {
            if (el) el.indeterminate = view.allState === "some";
          }}
          onChange={view.toggleAll}
          style={{ width: 20, height: 20, accentColor: "var(--brand)" }}
        />
        Select all
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" className="btn-ghost" style={HALF} disabled={run.busy} onClick={() => setAsking("approve")}>
          Approve {which} ({n})
        </button>
        <button type="button" className="btn-danger" style={HALF} disabled={run.busy} onClick={() => setAsking("reject")}>
          Reject {which} ({n})
        </button>
      </div>
    </div>
  );
}

function RunStatus({ run }: { run: AiApprovalRun }) {
  const { working, outcome } = run;
  if (working)
    return (
      <div role="status" className="card" style={{ padding: 11, fontSize: 12.5, marginBottom: 10, position: "sticky", top: 0, zIndex: 2 }}>
        {working.text}
        <div role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={working.total} aria-valuenow={working.total ? working.done : undefined} style={{ height: 6, marginTop: 8, borderRadius: 6, background: "var(--line2)", overflow: "hidden" }}>
          <div style={{ height: "100%", borderRadius: 6, background: "var(--brand)", width: working.total ? `${Math.round(((working.done ?? 0) / working.total) * 100)}%` : "33%" }} />
        </div>
      </div>
    );
  if (!outcome) return null;
  return (
    <div role={outcome.ok ? "status" : "alert"} className="card" style={{ padding: 11, fontSize: 12.5, marginBottom: 10, whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: outcome.ok ? "var(--ink)" : "var(--red)" }}>
      {plainText(outcome.text)}
      {outcome.failed.map((f, i) => (
        <div key={i} style={{ ...SMALL, marginTop: 6 }}>
          <b>{plainText(f.title)}</b>: {plainText(f.message)}
        </div>
      ))}
    </div>
  );
}

/** The phone page of the person's high-risk AI changes: the same list, filters and Approve / Reject as the desktop section. */
export function MobileAiApprovals({ onBack }: { onBack: () => void }) {
  const [filter, setFilter] = useState<ApprovalFilter>("waiting");
  const { q, items, counts } = useAiApprovals(filter);
  const view = useApprovalView(items);
  const run = useAiApprovalRun();
  const delegated = useDelegatedApprovals();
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
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={`chip${filter === f.key ? " on" : ""}`}
              onClick={() => {
                setFilter(f.key);
                view.clear();
              }}
            >
              {f.label} ({counts[f.key]})
            </button>
          ))}
        </div>
        {view.modules.length > 1 && (
          <div style={{ marginBottom: 10 }}>
            <ModuleFilter view={view} className="fld-i" />
          </div>
        )}
        {filter === "waiting" && <BulkBar view={view} run={run} />}
        {filter === "expired" && view.retryable.length > 1 && (
          <button type="button" className="btn-ghost" style={{ ...HALF, marginBottom: 10 }} disabled={run.busy} onClick={() => void run.retry(view.retryable)}>
            Retry all ({view.retryable.length})
          </button>
        )}
        <RunStatus run={run} />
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
          view.shown.map((it) => (
            <Card key={it.id} it={it} run={run} now={now} startOpen={items.length <= OPEN_UP_TO} tick={view.canTick(it.id) ? { on: view.isTicked(it.id), toggle: () => view.toggle(it.id) } : undefined} />
          ))
        )}
        {view.hidden > 0 && (
          <button type="button" className="btn-ghost" style={HALF} onClick={view.showMore}>
            Show more ({view.hidden} left)
          </button>
        )}
        {filter === "waiting" && delegated.items.length > 0 && (
          <>
            <div className="card-t" style={{ margin: "14px 0 8px" }}>
              Waiting for people you approve for
            </div>
            {delegated.items.map((it) => (
              <Card key={it.id} it={it} run={run} now={now} startOpen={delegated.items.length <= OPEN_UP_TO} />
            ))}
          </>
        )}
        <MobileConnectedApps />
      </div>
    </div>
  );
}
