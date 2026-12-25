import { useState } from "react";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { FULL_ACCESS_GRANTER_HELP, FULL_ACCESS_GRANTER_LABEL, fullAccessGranterConfirmText, useFullAccessGranter } from "../lib/fullAccessGranter";

const line = { fontSize: 12.5, color: "var(--hz-c-ink-muted)", margin: "0 2px 8px" } as const;

export function MobileFullAccessGranter({ userId, memberName }: { userId: number; memberName: string }) {
  const confirm = useConfirm();
  const notify = useNotify();
  const { status, failed, shown, editable, reload, save } = useFullAccessGranter(userId);
  const [busy, setBusy] = useState(false);

  if (!shown) return null;

  const change = async (ticked: boolean) => {
    const title = ticked ? "Let them give full access?" : "Stop them giving full access?";
    if (!(await confirm({ title, body: fullAccessGranterConfirmText(memberName, ticked), confirmLabel: ticked ? "Allow" : "Stop" }))) return;
    setBusy(true);
    try {
      await save(ticked);
    } catch (e) {
      await notify({ title: "Couldn't save", body: e instanceof Error ? e.message : "Please try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginBottom: 13 }}>
      <div className="ey" style={{ color: "var(--hz-c-ink-muted)", margin: "4px 2px 6px" }}>Full access</div>
      <div style={line}>{FULL_ACCESS_GRANTER_HELP}</div>
      {failed ? (
        <div style={line}>
          Could not check who may give full access.{" "}
          <button type="button" onClick={reload} style={{ textDecoration: "underline", background: "none", border: "none", padding: 0 }}>
            Try again
          </button>
        </div>
      ) : (
        <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, margin: "0 2px", fontSize: 14 }}>
          <input type="checkbox" checked={status?.ticked ?? false} disabled={!editable || busy} onChange={(e) => void change(e.target.checked)} style={{ width: 20, height: 20 }} />
          {FULL_ACCESS_GRANTER_LABEL}
        </label>
      )}
    </div>
  );
}
