import { useState } from "react";
import { useAuth } from "./AuthContext";
import { inPhoneApp } from "../lib/nativeSession";
import { canOpenAgain, signInStepMessage } from "./loginErrors";
import { SignInError } from "./SignInError";
import { useSignInStep } from "./useSignInStep";


export const CREW_LOGIN_PREFIX = "EMP-";
export const CREW_PIN_LENGTH = 6;

/** What the staff-code box keeps from a typed or pasted value. */
export function crewCodeInput(raw: string): string {
  const s = raw.toUpperCase().replace(/\s+/g, "");
  const rest = s.startsWith(CREW_LOGIN_PREFIX) ? s.slice(CREW_LOGIN_PREFIX.length) : s.startsWith("EMP") ? s.slice(3) : s;
  return rest.replace(/[^0-9-]/g, "").slice(0, 9);
}

export function CrewPinForm({
  onTotp,
  onBack,
  onOther,
}: {
  onTotp: (challenge: string, remember: boolean) => void;
  onBack: () => void;
  onOther?: () => void;
}) {
  const { pinLogin } = useAuth();
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [remember, setRemember] = useState(() => inPhoneApp());
  const { busy, err, accepted, run, edited } = useSignInStep();
  const ready = (accepted || (/^\d/.test(code) && pin.length === CREW_PIN_LENGTH)) && !busy;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    await run(
      async () => {
        const res = await pinLogin(`${CREW_LOGIN_PREFIX}${code}`, pin, remember);
        if (res.kind === "totp") onTotp(res.challenge, remember);
      },
      (e) => {
        if (!canOpenAgain(e)) setPin("");
        return signInStepMessage(e, "Could not sign in. Try again.");
      },
    );
  }

  const box =
    "h-[52px] w-full rounded-xl border border-border-strong bg-surface px-3.5 text-[16px] text-ink outline-none placeholder:text-ink-muted focus:border-primary focus:ring-2 focus:ring-primary/20";

  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Crew sign-in">
      <div>
        <label htmlFor="crew-code" className="mb-1.5 block text-[14px] font-semibold text-ink">
          Staff code
        </label>
        <div className="flex items-stretch">
          <span className="flex items-center rounded-l-xl border border-r-0 border-border-strong bg-surface-2 px-3 font-mono text-[16px] text-ink-secondary">
            {CREW_LOGIN_PREFIX}
          </span>
          <input
            id="crew-code"
            name="username"
            className={`${box} rounded-l-none font-mono`}
            inputMode="numeric"
            autoComplete="username"
            placeholder="0042"
            value={code}
            onChange={(e) => {
              setCode(crewCodeInput(e.target.value));
              edited();
            }}
            autoFocus
            required
          />
        </div>
      </div>
      <div>
        <label htmlFor="crew-pin" className="mb-1.5 block text-[14px] font-semibold text-ink">
          PIN
        </label>
        <input
          id="crew-pin"
          name="password"
          type="password"
          className={`${box} text-center font-mono tracking-[0.4em]`}
          inputMode="numeric"
          autoComplete="current-password"
          placeholder="••••••"
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, "").slice(0, CREW_PIN_LENGTH));
            edited();
          }}
          required
        />
        <div className="mt-1.5 text-[13px] text-ink-secondary">
          Forgot your PIN? Ask the office to set a new one.
        </div>
      </div>
      <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-3 text-[15px] text-ink">
        <input
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
          className="h-5 w-5 accent-primary"
        />
        Remember me
      </label>
      {err && <SignInError>{err}</SignInError>}
      <button
        type="submit"
        disabled={!ready}
        className="min-h-[54px] w-full rounded-2xl bg-primary px-4 text-[17px] font-semibold text-white dark:text-bg dark:disabled:text-white disabled:opacity-50"
      >
        {busy ? "Signing in…" : accepted ? "Try again" : "Sign in"}
      </button>
      <div className="!mt-1 text-center">
        <button
          type="button"
          onClick={onOther ?? onBack}
          className="min-h-[44px] w-full text-[15px] font-semibold text-primary underline-offset-2 hover:underline dark:text-primary-ink"
        >
          {onOther ? "Not you? Sign in with another account" : "Sign in with email instead"}
        </button>
      </div>
    </form>
  );
}
