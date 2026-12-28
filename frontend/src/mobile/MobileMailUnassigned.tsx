import { useState } from "react";
import { useToast } from "../hooks/useToast";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import {
  heldMailText,
  mailErrorText,
  parseAssignee,
  useMailAssignees,
  useUnassignedMail,
  type UnassignedMailbox,
} from "../pages/MailCenter/mail-unassigned";

const card = { background: "var(--hz-c-surface)", border: "1px solid var(--hz-dk-border, #e3e6e0)", borderRadius: 13, padding: "11px 12px" } as const;
const clip = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;

/** The admin-only Unassigned folder on the phone: the same mailboxes, mail and two fixes as the desktop panel. */
export function MobileMailUnassigned({ q, onOpen }: { q: string; onOpen: (threadId: string) => void }) {
  const mail = useUnassignedMail(q);
  const assignees = useMailAssignees();
  const toast = useToast();
  const [registering, setRegistering] = useState<string | null>(null);
  const [assignee, setAssignee] = useState("");

  async function reactivate(m: UnassignedMailbox) {
    try {
      await mail.reactivate(m);
      toast.success(`${m.address} is switched back on`);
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
    } catch (e) {
      toast.error(mailErrorText(e, "Could not register the mailbox"));
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ ...card, background: "var(--hz-c-warning-bg, #fdf3e1)", fontSize: 12, lineHeight: 1.45, color: "var(--hz-c-ink)" }}>
        <strong>Mail nobody can see.</strong> These messages arrived at an address with no active mailbox. Register the address or
        switch its mailbox back on.
      </div>

      {mail.summaryError && (
        <div role="alert" style={{ fontSize: 12, color: "var(--red)", textAlign: "center", padding: "10px 0" }}>
          Could not load the mailboxes. {mail.summaryError}
        </div>
      )}
      {!mail.summaryLoading && !mail.summaryError && mail.mailboxes.length === 0 && (
        <div className="empty">
          <div className="empty-t">Nothing here</div>
          <div className="empty-s">No mail was found at an address without an active mailbox.</div>
        </div>
      )}

      {mail.mailboxes.map((m) => {
        const picked = mail.mailbox === m.address;
        const busy = mail.busy === m.address;
        return (
          <div key={m.address} style={{ ...card, borderColor: picked ? "var(--hz-c-primary)" : "var(--hz-dk-border, #e3e6e0)" }}>
            <div onClick={() => mail.pick(picked ? null : m.address)} style={{ cursor: "pointer" }}>
              <div style={{ ...clip, fontSize: 12.5, fontWeight: 700, color: "var(--hz-c-ink)" }}>{m.address || "(no address)"}</div>
              <div style={{ fontSize: 11.5, color: "var(--hz-c-ink-muted)", marginTop: 2 }}>
                {m.state === "inactive" ? "Mailbox switched off" : "Not registered as a mailbox"} · {heldMailText(m)}
              </div>
            </div>
            <div style={{ display: "flex", gap: 7, marginTop: 8, flexWrap: "wrap" }}>
              {m.state === "inactive" ? (
                <button type="button" className="tinybtn" disabled={busy} onClick={() => void reactivate(m)}>
                  {busy ? "Switching on…" : "Switch back on"}
                </button>
              ) : m.address ? (
                <button
                  type="button"
                  className="tinybtn"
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
              <div style={{ display: "flex", gap: 7, marginTop: 8 }}>
                <select
                  value={assignee}
                  onChange={(e) => setAssignee(e.target.value)}
                  aria-label={`Assign ${m.address} to`}
                  disabled={busy}
                  style={{ flex: 1, minWidth: 0, height: 34, borderRadius: 9, border: "1px solid var(--hz-dk-border, #e3e6e0)", background: "var(--hz-c-surface)", fontSize: 12.5, padding: "0 8px" }}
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
                <button type="button" className="tinybtn" disabled={busy || !assignee} onClick={() => void register(m)}>
                  {busy ? "Registering…" : "Register"}
                </button>
              </div>
            )}
          </div>
        );
      })}

      {mail.mailboxes.length > 0 && (
        <div className="eyebrow" style={{ marginTop: 6 }}>
          {mail.mailbox ?? "All unassigned mail"} ({mail.total})
        </div>
      )}
      {mail.listError && (
        <div role="alert" style={{ fontSize: 12, color: "var(--red)", textAlign: "center", padding: "10px 0" }}>
          Could not load the mail. {mail.listError}
        </div>
      )}
      {mail.threads.map((t) => (
        <div key={t.id} onClick={() => onOpen(t.id)} style={{ ...card, cursor: "pointer", borderColor: t.unread ? "var(--hz-dk-primary-line, #bcdcd7)" : "var(--hz-dk-border, #e3e6e0)" }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span style={{ ...clip, flex: 1, minWidth: 0, fontSize: 13, fontWeight: t.unread ? 800 : 600, color: "var(--hz-c-ink)" }}>
              {t.counterpartyName || t.counterpartyEmail || "(unknown)"}
            </span>
            <span style={{ flex: "none", fontSize: 10, color: "var(--hz-c-ink-soft)" }}>{t.lastMessageAt ? fmtDate(t.lastMessageAt) : ""}</span>
          </div>
          <div style={{ ...clip, fontSize: 12.5, fontWeight: t.unread ? 700 : 500, color: "var(--hz-c-ink)", marginTop: 2 }}>{t.subject}</div>
          <div style={{ ...clip, fontSize: 11.5, color: "var(--hz-c-ink-muted)", marginTop: 1 }}>{t.lastSnippet}</div>
          <div style={{ ...clip, fontSize: 10.5, color: "var(--hz-c-ink-soft)", marginTop: 3 }}>{t.mailboxAddress}</div>
        </div>
      ))}
      {mail.hasMore && (
        <div style={{ padding: "8px 0 4px", textAlign: "center" }}>
          <button type="button" className="tinybtn" onClick={mail.loadMore}>
            Load more ({mail.threads.length} of {mail.total})
          </button>
        </div>
      )}
    </div>
  );
}
