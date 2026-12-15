import { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { PhoneInput } from "../../vendor/scm/components/PhoneInput";

type Status = "idle" | "saving" | "ok" | "error";

const INPUT =
  "rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20";

/**
 * The service case's Phone field with a country picker (owner 2026-12-14): a
 * number typed the local way was sent to WhatsApp as Malaysian (+60) whatever
 * country it belonged to. Saves the E.164 number when focus leaves the field.
 */
export function CasePhoneEdit({
  value,
  onSave,
}: {
  value: string | null;
  onSave: (next: string | null) => Promise<void>;
}) {
  const original = value ?? "";
  const [draft, setDraft] = useState(original);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(original);
  }, [original]);

  async function commit() {
    if (draft === original) return;
    setStatus("saving");
    setError(null);
    try {
      await onSave(draft === "" ? null : draft);
      setStatus("ok");
    } catch (e) {
      setStatus("error");
      setError(e instanceof Error && e.message ? e.message : "Something went wrong. Please try again.");
    }
  }

  return (
    <div
      onBlur={(e) => {
        const to = e.relatedTarget as Element | null;
        if (to && (e.currentTarget.contains(to) || to.closest('[role="listbox"]'))) return;
        void commit();
      }}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Phone</span>
        {status === "saving" && (
          <span className="text-[9px] font-medium uppercase tracking-wider text-accent">saving…</span>
        )}
        {status === "ok" && <Check size={12} className="text-synced" />}
        {status === "error" && <X size={12} className="text-err" />}
      </div>
      <PhoneInput
        aria-label="Phone"
        className={INPUT}
        value={draft}
        onChange={(next) => {
          setDraft(next);
          setStatus("idle");
        }}
      />
      {error && <div className="mt-1 text-[11px] text-err">{error}</div>}
    </div>
  );
}
