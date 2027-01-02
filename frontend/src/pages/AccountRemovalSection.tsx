import { Button } from "../components/Button";
import { useAccountRemovalSheet } from "../components/AccountRemovalSheet";
import { ACCOUNT_REMOVAL_TITLE, accountRemovalSent, useAccountRemoval } from "../lib/accountRemoval";

export function AccountRemovalSection() {
  const { sentAt, busy, error, send } = useAccountRemoval();
  const { ask, sheet } = useAccountRemovalSheet(send);

  return (
    <section className="mt-6 rounded-md border border-border bg-surface p-6 shadow-stone">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Account removal</h2>
          <div role="status" className="mt-1 text-[12px] text-ink-secondary">
            {sentAt ? accountRemovalSent(sentAt) : "Ask IT to remove your account."}
          </div>
          {error && <div role="alert" className="mt-1 text-[12px] text-err">{error}</div>}
        </div>
        {!sentAt && (
          <Button variant="secondary" className="max-lg:h-11" disabled={busy} onClick={ask}>
            {busy ? "Sending…" : ACCOUNT_REMOVAL_TITLE}
          </Button>
        )}
      </div>
      {sheet}
    </section>
  );
}
