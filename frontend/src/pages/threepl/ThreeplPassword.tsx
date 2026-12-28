import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { threeplApi, threeplToken, ThreeplApiError } from "./api";

const INPUT = "h-11 w-full rounded-md border border-border bg-surface px-3 text-[16px] text-ink outline-none focus:border-primary sm:text-[13px]";
const PRIMARY = "inline-flex h-11 w-full items-center justify-center rounded-md bg-primary text-[13px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";

export function ThreeplPassword({ onExpired }: { onExpired: (notice: string) => void }) {
  const navigate = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (next !== again) { setError("The two new passwords are not the same."); return; }
    setBusy(true);
    setError(null);
    try {
      const out = await threeplApi.changePassword(current, next);
      threeplToken.set(out.token);
      setDone(true);
    } catch (err) {
      if (err instanceof ThreeplApiError && err.status === 401) { onExpired(err.message); return; }
      setError(err instanceof Error && err.message ? err.message : "The password could not be changed.");
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-semibold">{label}</span>
      <input type="password" autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} className={INPUT} />
    </label>
  );

  return (
    <div className="mx-auto w-full max-w-[400px] rounded-xl border border-border bg-surface p-5 shadow-sm">
      <h1 className="m-0 text-[18px] font-bold">Change password</h1>
      {done ? (
        <>
          <div role="status" className="mt-4 rounded-md border border-synced/30 bg-synced/10 px-3 py-2 text-[12.5px]">Your password is changed. Other devices are signed out.</div>
          <button type="button" className={`${PRIMARY} mt-4`} onClick={() => navigate("/3pl")}>Back to deliveries</button>
        </>
      ) : (
        <form onSubmit={submit} className="mt-4 flex flex-col gap-4" noValidate>
          {field("Current password", current, setCurrent, "current-password")}
          {field("New password", next, setNext, "new-password")}
          {field("New password again", again, setAgain, "new-password")}
          <p className="m-0 text-[11.5px] text-ink-muted">Use at least 10 characters. A few words together are strong and easy to remember.</p>
          {error && <div role="alert" className="rounded-md border border-err/30 bg-err-bg px-3 py-2 text-[12.5px] text-err">{error}</div>}
          <button type="submit" className={PRIMARY} disabled={busy || !current || !next || !again}>{busy ? "Saving" : "Save new password"}</button>
          <Link to="/3pl" className="text-center text-[12px] font-semibold text-primary hover:underline">Cancel</Link>
        </form>
      )}
    </div>
  );
}
