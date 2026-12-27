import { useRef, useState } from "react";
import { useDialog } from "../hooks/useDialog";

/**
 * Approve / Reject on a request card. One review at a time, so a second tap does
 * nothing while the first is on its way, and Reject asks why before it is sent.
 * `post` handles its own errors.
 */
export function useRequestReview() {
  const dialog = useDialog();
  const [sendingId, setSendingId] = useState<number | null>(null);
  const inFlight = useRef(false);

  async function review(id: number, rejecting: string | null, post: (reason: string) => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      let reason = "";
      if (rejecting) {
        const answer = await dialog.prompt({ title: rejecting, message: "Tell them why.", placeholder: "Reason", confirmLabel: "Reject", danger: true, required: true });
        if (!answer) return;
        reason = answer.slice(0, 300);
      }
      setSendingId(id);
      await post(reason);
    } finally {
      inFlight.current = false;
      setSendingId(null);
    }
  }

  return { sendingId, review };
}
