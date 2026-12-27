import { Button } from "../components/Button";
import { useDialog } from "../hooks/useDialog";
import {
  ACCOUNT_REMOVAL_TEXT,
  ACCOUNT_REMOVAL_TITLE,
  accountRemovalSent,
  useAccountRemoval,
} from "../lib/accountRemoval";

export function AccountRemovalSection() {
  const dialog = useDialog();
  const { sentAt, busy, error, send } = useAccountRemoval();

  async function ask() {
    const yes = await dialog.confirm({
      title: ACCOUNT_REMOVAL_TITLE,
      message: ACCOUNT_REMOVAL_TEXT,
      confirmLabel: "Send request",
    });
    if (yes) await send();
  }

  return (
    <section className="mt-6 rounded-md border border-border bg-surface p-6 shadow-stone">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Account removal</h2>
          <div role="status" className="mt-1 text-[12px] text-ink-secondary">
            {sentAt ? accountRemovalSent(sentAt) : "Ask IT to remove your account and data."}
          </div>
          {error && <div role="alert" className="mt-1 text-[12px] text-err">{error}</div>}
        </div>
        {!sentAt && (
          <Button variant="secondary" disabled={busy} onClick={() => void ask()}>
            {busy ? "Sending…" : ACCOUNT_REMOVAL_TITLE}
          </Button>
        )}
      </div>
    </section>
  );
}
