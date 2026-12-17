import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, MailWarning, Paperclip } from "lucide-react";
import { useToast } from "../../hooks/useToast";
import { cn } from "../../lib/utils";
import { fmtDate } from "../../../../shared/src/vendor/shared/format";
import {
  heldMailText,
  mailErrorText,
  parseAssignee,
  useMailAssignees,
  useUnassignedMail,
  type UnassignedMailbox,
} from "./mail-unassigned";

const actionCls =
  "inline-flex items-center gap-1.5 rounded-md border border-primary bg-primary px-2.5 py-1 text-[11.5px] font-bold text-white transition hover:bg-primary-ink disabled:cursor-not-allowed disabled:opacity-50";

/** The admin-only Unassigned folder: mail at addresses no active mailbox covers, and the two ways to give it an owner. */
export function UnassignedPanel({ q, onChanged }: { q: string; onChanged: () => void }) {
  const mail = useUnassignedMail(q);
  const assignees = useMailAssignees();
  const toast = useToast();
  const navigate = useNavigate();
  const [registering, setRegistering] = useState<string | null>(null);
  const [assignee, setAssignee] = useState("");

  async function reactivate(m: UnassignedMailbox) {
    try {
      await mail.reactivate(m);
      toast.success(`${m.address} is switched back on`);
      onChanged();
    } catch (e) {
      toast.error(mailErrorText(e, "Could not switch the mailbox back on"));
    }
  }

  async function register(m: UnassignedMailbox) {
    const to = parseAssignee(assignee, assignees.people);
    if (!to) return;
    try {
      await mail.register(m, to);
      toast.success(`${m.address} is now a mailbox`);
      setRegistering(null);
      setAssignee("");
      onChanged();
    } catch (e) {
      toast.error(mailErrorText(e, "Could not register the mailbox"));
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-accent bg-warning-bg p-4">
        <p className="m-0 flex items-center gap-2 text-[13px] font-semibold text-warning-text">
          <MailWarning className="h-4 w-4" />
          Mail nobody can see
        </p>
        <p className="m-0 mt-1 text-[12px] leading-relaxed text-warning-text">
          These messages arrived at an address that has no active mailbox, so they are in no one's inbox. Register the
          address or switch its mailbox back on, and the mail moves to that mailbox's readers.
        </p>
      </div>

      {mail.summaryError && <p className="m-0 text-[12px] text-err">Could not load the mailboxes. {mail.summaryError}</p>}
      {!mail.summaryLoading && !mail.summaryError && mail.mailboxes.length === 0 && (
        <div className="rounded-xl border border-border bg-surface px-4 py-10 text-center text-[13px] text-ink-muted">
          Nothing here. Every address that has received mail belongs to an active mailbox.
        </div>
      )}

      {mail.mailboxes.length > 0 && (
        <ul className="m-0 list-none space-y-2 p-0">
          {mail.mailboxes.map((m) => {
            const picked = mail.mailbox === m.address;
            const busy = mail.busy === m.address;
            return (
              <li key={m.address} className={cn("rounded-xl border bg-surface p-3", picked ? "border-primary" : "border-border")}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <button
                    type="button"
                    onClick={() => mail.pick(picked ? null : m.address)}
                    aria-pressed={picked}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate font-mono text-[12.5px] font-semibold text-ink">{m.address || "(no address)"}</span>
                    <span className="block text-[11.5px] text-ink-muted">
                      {m.state === "inactive" ? "Mailbox switched off" : "Not registered as a mailbox"} · {heldMailText(m)}
                    </span>
                  </button>
                  {m.state === "inactive" ? (
                    <button type="button" className={actionCls} disabled={busy} onClick={() => void reactivate(m)}>
                      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Switch back on
                    </button>
                  ) : m.address ? (
                    <button
                      type="button"
                      className={actionCls}
                      disabled={busy}
                      onClick={() => {
                        setRegistering(registering === m.address ? null : m.address);
                        setAssignee("");
                      }}
                    >
                      Register mailbox
                    </button>
                  ) : null}
                </div>
                {registering === m.address && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
                    <select
                      value={assignee}
                      onChange={(e) => setAssignee(e.target.value)}
                      aria-label={`Assign ${m.address} to`}
                      disabled={busy}
                      className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-[12.5px] text-ink outline-none focus:border-primary"
                    >
                      <option value="">Assign to…</option>
                      <optgroup label="Department (shared mailbox)">
                        {assignees.departments.map((d) => (
                          <option key={d} value={`dept:${d}`}>{d}</option>
                        ))}
                      </optgroup>
                      <optgroup label="Person">
                        {assignees.people.map((p) => (
                          <option key={p.id} value={`person:${p.id}`}>{p.name}</option>
                        ))}
                      </optgroup>
                    </select>
                    <button type="button" className={actionCls} disabled={busy || !assignee} onClick={() => void register(m)}>
                      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Register
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {mail.mailboxes.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <p className="m-0 border-b border-border px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
            {mail.mailbox ?? "All unassigned mail"} ({mail.total})
          </p>
          {mail.listError && <p className="m-0 px-4 py-3 text-[12px] text-err">Could not load the mail. {mail.listError}</p>}
          {!mail.listError && !mail.listLoading && mail.threads.length === 0 && (
            <p className="m-0 px-4 py-6 text-center text-[12.5px] text-ink-muted">No mail matches.</p>
          )}
          <ul className="m-0 list-none divide-y divide-border/60 p-0">
            {mail.threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/mail-center/${t.id}`)}
                  className="flex w-full items-baseline gap-3 px-4 py-2.5 text-left transition hover:bg-surface-dim"
                >
                  <span className={cn("w-44 shrink-0 truncate text-[12.5px] text-ink", t.unread && "font-bold")}>
                    {t.counterpartyName || t.counterpartyEmail || "(unknown)"}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">
                    <span className={cn("text-ink", t.unread && "font-bold")}>{t.subject}</span>
                    <span className="text-ink-muted"> — {t.lastSnippet}</span>
                  </span>
                  {t.hasAttachment && <Paperclip className="h-3 w-3 shrink-0 self-center text-ink-muted" aria-label="Has attachment" />}
                  <span className="shrink-0 font-mono text-[11px] text-ink-muted">{t.mailboxAddress}</span>
                  <span className="shrink-0 text-[11px] text-ink-muted">{t.lastMessageAt ? fmtDate(t.lastMessageAt) : ""}</span>
                </button>
              </li>
            ))}
          </ul>
          {mail.hasMore && (
            <div className="border-t border-border px-4 py-2 text-center">
              <button type="button" onClick={mail.loadMore} className="text-[12px] font-semibold text-primary hover:underline">
                Load more ({mail.threads.length} of {mail.total})
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
