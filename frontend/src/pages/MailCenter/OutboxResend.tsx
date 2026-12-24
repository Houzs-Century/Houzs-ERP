import { useEffect, useState } from "react";
import { useToast } from "../../hooks/useToast";
import { fetchResendCheck, resendOutbox } from "./mail-actions";

/** Re-send button for a failed outbox mail; the server decides whether it may (HC-0307). */
export function OutboxResend({ id, buttonClass, noteClass }: { id: string; buttonClass: string; noteClass: string }) {
  const toast = useToast();
  const [check, setCheck] = useState<{ canResend: boolean; reason: string | null } | null>(null);
  const [state, setState] = useState<"idle" | "sending" | "queued">("idle");

  useEffect(() => {
    let live = true;
    void fetchResendCheck(id)
      .then((r) => { if (live) setCheck(r); })
      .catch(() => { if (live) setCheck({ canResend: false, reason: "Couldn't check whether this can be re-sent." }); });
    return () => { live = false; };
  }, [id]);

  async function resend() {
    setState("sending");
    try {
      await resendOutbox(id);
      setState("queued");
    } catch (e) {
      setState("idle");
      toast.error(e instanceof Error ? e.message : "Couldn't re-send this email.");
    }
  }

  if (state === "queued") return <div className={noteClass}>Queued. It goes out within 5 minutes.</div>;
  if (!check) return null;
  if (!check.canResend) return <div className={noteClass}>{check.reason}</div>;
  return (
    <button type="button" className={buttonClass} disabled={state === "sending"} onClick={() => void resend()}>
      {state === "sending" ? "Re-sending..." : "Re-send"}
    </button>
  );
}
