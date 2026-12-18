import { useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { ALIASES_KEY, addAlias, fetchAliases, removeAlias, type MailAlias } from "../MailCenter/mail-aliases";
import { mailErrorText } from "../MailCenter/mail-unassigned";

/** The alias addresses of one mailbox, with add and remove, inside the Mailboxes edit panel. */
export function MailboxAliases({ addressId, mailbox, onChanged }: { addressId: string; mailbox: string; onChanged: () => void }) {
  const toast = useToast();
  const { data, error, reload } = useQuery<MailAlias[]>(ALIASES_KEY, fetchAliases);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const aliases = (data ?? []).filter((a) => a.addressId === addressId);
  const domain = mailbox.split("@")[1] ?? "";
  const typed = value.trim().toLowerCase();
  const full = typed.includes("@") ? typed : typed ? `${typed}@${domain}` : "";

  async function add() {
    if (!full) return;
    setBusy("add");
    try {
      await addAlias(addressId, full);
      toast.success(`${full} now shows in ${mailbox}`);
      setValue("");
      reload();
      onChanged();
    } catch (e) {
      toast.error(mailErrorText(e, "Could not add the alias"));
    } finally {
      setBusy(null);
    }
  }

  async function remove(a: MailAlias) {
    setBusy(a.id);
    try {
      await removeAlias(addressId, a.id);
      toast.success(`${a.alias} removed`);
      reload();
      onChanged();
    } catch (e) {
      toast.error(mailErrorText(e, "Could not remove the alias"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="text-[10px] leading-snug text-ink-muted">
        Mail sent to an alias shows in this mailbox, for the same people. Replies still go out from the sender's own address.
      </div>
      {error && <div className="text-[11px] text-err">Could not load the aliases. {error}</div>}
      {aliases.length > 0 && (
        <ul className="m-0 list-none space-y-1 p-0">
          {aliases.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface px-2.5 py-1.5">
              <span className="min-w-0 truncate font-mono text-[12px] text-ink">{a.alias}</span>
              <button
                type="button"
                onClick={() => void remove(a)}
                disabled={busy !== null}
                aria-label={`Remove alias ${a.alias}`}
                className="shrink-0 rounded-md p-1 text-ink-muted transition hover:bg-surface-dim hover:text-err disabled:opacity-50"
              >
                {busy === a.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={value}
          disabled={busy !== null}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
          placeholder={`name@${domain}`}
          aria-label="Alias address"
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface px-3 text-[12.5px] text-ink outline-none focus:border-primary disabled:opacity-60"
        />
        <button
          type="button"
          onClick={() => void add()}
          disabled={busy !== null || !full}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-[12px] font-semibold text-ink-secondary hover:text-ink disabled:opacity-50"
        >
          {busy === "add" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          Add alias
        </button>
      </div>
    </div>
  );
}
