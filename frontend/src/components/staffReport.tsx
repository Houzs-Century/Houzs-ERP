import { useRef, useState } from "react";
import { Check, MessageSquare } from "lucide-react";
import { api } from "../api/client";
import { cn } from "../lib/utils";
import { IconTile, PlainSheet, PRIMARY_BUTTON, QUIET_BUTTON, SheetTitle } from "./PlainSheet";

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

const LINK =
  "min-h-[44px] rounded px-1 py-1 text-[12px] text-ink-secondary underline underline-offset-2 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary lg:min-h-0 lg:text-[10.5px] lg:text-ink-muted";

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
    <PlainSheet label={title} onClose={onClose} onBackdrop={null}>
      {state === "sent" ? (
        <>
          <IconTile tone="primary"><Check size={28} strokeWidth={1.9} /></IconTile>
          <SheetTitle>Report sent</SheetTitle>
          <p role="status" className="mt-2 text-[16px] leading-snug text-ink-secondary">{REPORT_SENT}</p>
          <button type="button" autoFocus className={`mt-6 ${PRIMARY_BUTTON}`} onClick={onClose}>Close</button>
        </>
      ) : (
        <>
          <SheetTitle>{title}</SheetTitle>
          <p className="mt-1.5 text-[15px] leading-snug text-ink-secondary">Only the people who handle reports see this.</p>
          <fieldset className="mt-3">
            <legend className="sr-only">What is wrong?</legend>
            {REPORT_REASONS.map(([value, words], i) => (
              <label
                key={value}
                className="flex min-h-[52px] cursor-pointer items-center gap-4 border-b border-border-subtle text-[16px] has-[:checked]:font-semibold"
              >
                <input
                  type="radio"
                  name="report-reason"
                  autoFocus={i === 0}
                  checked={reason === value}
                  onChange={() => setReason(value)}
                  className="h-5 w-5 shrink-0 accent-primary"
                />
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
            className="mt-3 w-full resize-none rounded-xl border border-border-strong bg-bg px-3.5 py-2.5 text-[16px] text-ink placeholder:text-ink-secondary"
          />
          {failed && <p role="alert" className="mt-2 text-[14px] text-err">{failed}</p>}
          <button type="button" className={`mt-4 ${PRIMARY_BUTTON}`} disabled={!reason || state === "sending"} onClick={() => void submit()}>
            {state === "sending" ? "Sending…" : "Send report"}
          </button>
          <button type="button" className={`mt-1 ${QUIET_BUTTON}`} onClick={onClose}>Cancel</button>
        </>
      )}
    </PlainSheet>
  );
}

function ReportLink({ label, title, send, className }: { label: string; title: string; send: (r: Sent) => Promise<unknown>; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={cn(LINK, className)} onClick={(e) => { e.currentTarget.focus(); setOpen(true); }}>
        {label}
      </button>
      {open && <ReportForm title={title} send={send} onClose={() => setOpen(false)} />}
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
    <PlainSheet label="Before you post" onClose={() => setAsking(null)} onBackdrop={null}>
      <IconTile tone="primary"><MessageSquare size={28} strokeWidth={1.7} /></IconTile>
      <SheetTitle>Before you post</SheetTitle>
      <ul className="mt-3 space-y-3 text-[16px] leading-snug">
        {CHAT_RULES.match(/[^.]+\./g)?.map((rule) => (
          <li key={rule} className="flex gap-3">
            <Check aria-hidden size={18} strokeWidth={2.2} className="mt-0.5 shrink-0 text-primary" />
            <span>{rule.trim()}</span>
          </li>
        ))}
      </ul>
      {failed && <p role="alert" className="mt-3 text-[14px] text-err">That was not saved. Try again.</p>}
      <button type="button" autoFocus className={`mt-6 ${PRIMARY_BUTTON}`} onClick={() => void agree()}>I agree</button>
      <button type="button" className={`mt-1 ${QUIET_BUTTON}`} onClick={() => setAsking(null)}>Cancel</button>
    </PlainSheet>
  ) : null;

  return { whenAgreed, notice };
}
