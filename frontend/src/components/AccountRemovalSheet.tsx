import { useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { ACCOUNT_REMOVAL_TEXT } from "../lib/accountRemoval";
import { DANGER_BUTTON, IconTile, PlainSheet, PRIMARY_BUTTON, QUIET_BUTTON, SheetTitle } from "./PlainSheet";

const [WHO, ...KEPT] = ACCOUNT_REMOVAL_TEXT.split("\n\n");

/** The question before a removal request is sent, and the answer once it was; computer and phone. */
export function useAccountRemovalSheet(send: () => Promise<boolean>) {
  const [step, setStep] = useState<"ask" | "sent" | null>(null);
  const close = () => setStep(null);

  async function confirm() {
    close();
    if (await send()) setStep("sent");
  }

  const sheet =
    step === "ask" ? (
      <PlainSheet label="Ask to remove your account?" onClose={close} onBackdrop={close}>
        <IconTile tone="danger"><Trash2 size={28} strokeWidth={1.7} /></IconTile>
        <SheetTitle>Ask to remove your account?</SheetTitle>
        <p className="mt-2 text-[16px] leading-snug text-ink-secondary">{WHO}</p>
        <div className="mt-4 space-y-2 rounded-2xl bg-surface-2 px-4 py-3.5 text-[14px] leading-snug text-ink-secondary">
          {KEPT.map((line) => <p key={line}>{line}</p>)}
        </div>
        <button type="button" autoFocus className={`mt-5 ${DANGER_BUTTON}`} onClick={() => void confirm()}>
          Send request
        </button>
        <button type="button" className={`mt-1 ${QUIET_BUTTON}`} onClick={close}>Keep my account</button>
      </PlainSheet>
    ) : step === "sent" ? (
      <PlainSheet label="Request sent" onClose={close} onBackdrop={close}>
        <IconTile tone="primary"><Check size={28} strokeWidth={1.9} /></IconTile>
        <SheetTitle>Request sent</SheetTitle>
        <p className="mt-2 text-[16px] leading-snug text-ink-secondary">IT will contact you. You can keep using the app for now.</p>
        <button type="button" autoFocus className={`mt-6 ${PRIMARY_BUTTON}`} onClick={close}>Done</button>
      </PlainSheet>
    ) : null;

  return { ask: () => setStep("ask"), sheet };
}
