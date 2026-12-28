import { useState } from "react";
import { useToast } from "../../hooks/useToast";
import { useDialog } from "../../hooks/useDialog";
import { FULL_ACCESS_GRANTER_HELP, FULL_ACCESS_GRANTER_LABEL, fullAccessGranterConfirmText, useFullAccessGranter } from "../../lib/fullAccessGranter";
import { Eyebrow } from "./teamShared";

export function FullAccessGranterCard({ userId, memberName }: { userId: number; memberName: string }) {
  const toast = useToast();
  const dialog = useDialog();
  const { status, failed, shown, editable, reload, save } = useFullAccessGranter(userId);
  const [busy, setBusy] = useState(false);

  if (!shown) return null;

  async function change(ticked: boolean) {
    if (!(await dialog.confirm(fullAccessGranterConfirmText(memberName, ticked)))) return;
    setBusy(true);
    try {
      await save(ticked);
      toast.success(ticked ? `${memberName} may now give full access` : `${memberName} may no longer give full access`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-surface shadow-stone">
      <div className="border-b border-border-subtle px-5 py-3">
        <Eyebrow>Full access</Eyebrow>
      </div>
      <div className="flex flex-col gap-3 p-5">
        <p className="mb-0 text-[12.5px] leading-relaxed text-ink-secondary">{FULL_ACCESS_GRANTER_HELP}</p>
        {failed ? (
          <div className="rounded-md border border-err bg-err-bg px-3 py-2 text-[12px] text-err">
            Could not check who may give full access.{" "}
            <button type="button" className="underline" onClick={reload}>
              Try again
            </button>
          </div>
        ) : (
          <label className="flex items-center gap-2 text-[13px] text-ink">
            <input type="checkbox" checked={status?.ticked ?? false} disabled={!editable || busy} onChange={(e) => void change(e.target.checked)} />
            {FULL_ACCESS_GRANTER_LABEL}
          </label>
        )}
      </div>
    </div>
  );
}
