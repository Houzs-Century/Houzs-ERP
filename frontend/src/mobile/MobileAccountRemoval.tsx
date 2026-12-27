import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import {
  ACCOUNT_REMOVAL_TEXT,
  ACCOUNT_REMOVAL_TITLE,
  accountRemovalSent,
  useAccountRemoval,
} from "../lib/accountRemoval";

export function MobileAccountRemoval() {
  const confirm = useConfirm();
  const { sentAt, busy, error, send } = useAccountRemoval();

  async function ask() {
    if (await confirm({ title: ACCOUNT_REMOVAL_TITLE, body: ACCOUNT_REMOVAL_TEXT, confirmLabel: "Send request" })) await send();
  }

  return (
    <>
      {sentAt ? (
        <div role="status" style={{ marginTop: 10, fontSize: 12, textAlign: "center", color: "var(--hz-c-ink-muted)" }}>
          {accountRemovalSent(sentAt)}
        </div>
      ) : (
        <button type="button" className="btn-ghost" style={{ marginTop: 8 }} disabled={busy} onClick={() => void ask()}>
          {busy ? "Sending…" : ACCOUNT_REMOVAL_TITLE}
        </button>
      )}
      {error && <div role="alert" style={{ marginTop: 8, fontSize: 12, color: "var(--hz-c-err)" }}>{error}</div>}
    </>
  );
}
