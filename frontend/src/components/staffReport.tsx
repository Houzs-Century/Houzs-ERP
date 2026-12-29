import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import { useEscapeLayer } from "../lib/escapeStack";
import { cn } from "../lib/utils";

/** Report a message or a person, and the rules accepted before the first chat post; computer and phone. */
export const REPORT_REASONS = [
  ["rude", "Rude or threatening"],
  ["sexual", "Sexual"],
  ["spam", "Not work related or spam"],
  ["other", "Something else"],
] as const;

export const CHAT_RULES =
  "Keep it for work. No threats, insults, sexual content, or private details that are not needed for the job. Messages that break this can be removed.";
export const REPORT_SENT = "Thank you. Your report was sent to the management.";

const PRIMARY = "rounded-md bg-primary px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-50";
const QUIET = "rounded-md border border-border px-4 py-2 text-[13px] text-ink-secondary";
const LINK =
  "rounded px-1 py-1 text-[10.5px] text-ink-muted underline underline-offset-2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEscapeLayer(onClose, true);
  return createPortal(
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-ink/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="max-h-full w-full max-w-sm overflow-y-auto rounded-xl border border-border bg-surface p-4 text-left text-ink shadow-slab"
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

type Sent = { reason: string; note: string };

function ReportForm({ title, send, onClose }: { title: string; send: (r: Sent) => Promise<unknown>; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"ready" | "sending" | "sent">("ready");
  const [failed, setFailed] = useState<string | null>(null);

  async function submit() {
    setState("sending");
    setFailed(null);
    try {
      await send({ reason, note: note.trim() });
      setState("sent");
    } catch (e) {
      setState("ready");
      setFailed(e instanceof Error && e.message ? e.message : "Your report was not sent. Try again.");
    }
  }

  return (
    <Sheet label={title} onClose={onClose}>
      {state === "sent" ? (
        <>
          <p role="status" className="text-[13.5px]">{REPORT_SENT}</p>
          <div className="mt-4 flex justify-end">
            <button type="button" autoFocus className={PRIMARY} onClick={onClose}>Close</button>
          </div>
        </>
      ) : (
        <>
          <h2 className="text-[15px] font-bold">{title}</h2>
          <fieldset className="mt-2">
            <legend className="text-[12px] text-ink-secondary">What is wrong?</legend>
            {REPORT_REASONS.map(([value, words], i) => (
              <label key={value} className="flex items-center gap-2 py-2 text-[13.5px]">
                <input type="radio" name="report-reason" autoFocus={i === 0} checked={reason === value} onChange={() => setReason(value)} />
                {words}
              </label>
            ))}
          </fieldset>
          <textarea
            aria-label="Note (you can leave this empty)"
            placeholder="Note (you can leave this empty)"
            maxLength={500}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="mt-1 w-full resize-none rounded-md border border-border bg-bg px-3 py-2 text-[13px] text-ink"
          />
          {failed && <p role="alert" className="mt-2 text-[12px] text-err">{failed}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className={QUIET} onClick={onClose}>Cancel</button>
            <button type="button" className={PRIMARY} disabled={!reason || state === "sending"} onClick={() => void submit()}>
              {state === "sending" ? "Sending…" : "Send report"}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

function ReportLink({ label, title, send, className }: { label: string; title: string; send: (r: Sent) => Promise<unknown>; className?: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" className={cn(LINK, className)} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && (
        <ReportForm
          title={title}
          send={send}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** Under or beside a chat message somebody else wrote. */
export function ReportChatActions({ activityId, hasSender }: { activityId: number; hasSender: boolean }) {
  const send = (target: "message" | "person") => (r: Sent) =>
    api.post("/api/content-reports/project-chat", { activityId, target, ...r });
  return (
    <span className="inline-flex flex-wrap gap-x-2">
      <ReportLink label="Report message" title="Report message" send={send("message")} />
      {hasSender && <ReportLink label="Report this person" title="Report this person" send={send("person")} />}
    </span>
  );
}

export function ReportAnswer({ messageId }: { messageId: string }) {
  return (
    <ReportLink
      className="mt-1.5 block"
      label="Report this answer"
      title="Report this answer"
      send={(r) => api.post("/api/content-reports/assistant", { messageId, ...r })}
    />
  );
}

let agreedUser: number | null = null;

/** `whenAgreed(post)` runs `post` once this person has accepted the chat rules:
 *  at once when this tab already knows, otherwise after asking the server and,
 *  if they never agreed, showing the notice. Closing the notice posts nothing. */
export function useChatRules(userId: number | null) {
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const [failed, setFailed] = useState(false);
  const checking = useRef(false);

  async function askThen(post: () => void) {
    if (checking.current) return;
    checking.current = true;
    try {
      const r = await api.get<{ agreed: boolean }>("/api/content-reports/rules");
      if (r.agreed) {
        agreedUser = userId;
        post();
        return;
      }
    } catch (e) {
      console.warn("Chat rules not read, so the notice is shown", e);
    } finally {
      checking.current = false;
    }
    setFailed(false);
    setAsking(() => post);
  }

  function whenAgreed(post: () => void) {
    if (userId == null || agreedUser === userId) post();
    else void askThen(post);
  }

  async function agree() {
    setFailed(false);
    try {
      await api.post("/api/content-reports/rules/agree", {});
      agreedUser = userId;
      setAsking(null);
      asking?.();
    } catch {
      setFailed(true);
    }
  }

  const notice = asking ? (
    <Sheet label="Before you post" onClose={() => setAsking(null)}>
      <h2 className="text-[15px] font-bold">Before you post</h2>
      <p className="mt-2 text-[13.5px] leading-relaxed">{CHAT_RULES}</p>
      {failed && <p role="alert" className="mt-2 text-[12px] text-err">That was not saved. Try again.</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={QUIET} onClick={() => setAsking(null)}>Cancel</button>
        <button type="button" autoFocus className={PRIMARY} onClick={() => void agree()}>I agree</button>
      </div>
    </Sheet>
  ) : null;

  return { whenAgreed, notice };
}
