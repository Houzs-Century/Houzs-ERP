import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Check, Eye, EyeOff, Mail, UserRound } from "lucide-react";
import { IconTile, PRIMARY_BUTTON } from "../components/PlainSheet";
import { CrewPinForm } from "./CrewPinForm";
import { useAuth } from "./AuthContext";
import { resetLinkErrorMessage, signInErrorMessage, signInStepMessage } from "./loginErrors";
import type { EndedSession } from "./endedSession";
import { SignInError } from "./SignInError";
import { useSignInStep, useTryOpenAgain } from "./useSignInStep";
import { Button } from "../components/Button";
import { cn } from "../lib/utils";
import { api } from "../api/client";
import { useBranding } from "../hooks/useBranding";
import { CompanyMark } from "../components/CompanyMark";
import { HOUZS_COMPANY_CODE, shortCompanyName } from "../lib/branding";
import { PasswordStrengthMeter } from "../components/PasswordStrengthMeter";
import { validatePasswordStrength } from "../lib/passwordStrength";
import { AmbientSnow } from "../components/AmbientSnow";
import { consumeCorrelated, correlatedFetch } from "../lib/requestCorrelation";
import { readRememberedEmail } from "../lib/rememberedEmail";
import { todayMyt } from "../vendor/scm/lib/dates";
import { PRIVACY_POLICY_URL } from "../lib/privacyPolicy";


const LOGO_WORDMARK_SRC = "/logo-wordmark.png";
const INVERT_TO_CREAM = { filter: "brightness(0) invert(1)" } as const;

function AuthShell({
  eyebrow,
  title,
  subtitle,
  children,
}: {
  eyebrow: string;
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  const year = todayMyt().slice(0, 4);
  const branding = useBranding();
  return (
    <div
      className="relative min-h-screen overflow-hidden text-sidebar"
      style={{
        background:
          "radial-gradient(130% 115% at 26% -12%, #1d2519 0%, #141b13 46%, #0c110b 100%)",
      }}
    >
      <div className="slab-grain pointer-events-none absolute inset-0 opacity-70" />
      <div className="pointer-events-none absolute left-[10%] top-[14%] h-[560px] w-[560px]">
        <div
          className="auth-drift absolute inset-0 rounded-full blur-[150px]"
          style={{
            background:
              "radial-gradient(circle, rgba(63,107,83,0.26), rgba(63,107,83,0) 70%)",
          }}
        />
      </div>
      <div className="pointer-events-none absolute bottom-[6%] right-[8%] h-[460px] w-[460px]">
        <div
          className="auth-drift2 absolute inset-0 rounded-full blur-[150px]"
          style={{
            background:
              "radial-gradient(circle, rgba(45,75,60,0.5), rgba(45,75,60,0) 70%)",
          }}
        />
      </div>
      <AmbientSnow />
      {branding.companyCode === HOUZS_COMPANY_CODE && (
        <img
          src={LOGO_WORDMARK_SRC}
          alt=""
          aria-hidden
          draggable={false}
          style={INVERT_TO_CREAM}
          className="pointer-events-none absolute -bottom-12 -left-10 w-[520px] max-w-[64vw] object-contain opacity-[0.045]"
        />
      )}

      <div className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col items-center justify-center gap-14 px-6 py-12 lg:flex-row lg:justify-between lg:gap-10 lg:px-16">
        <div className="w-full max-w-2xl text-center lg:text-left">
          <div
            className="animate-rise mb-7 flex items-center justify-center gap-2 lg:justify-start"
            style={{ animationDelay: "0ms" }}
          >
            <span className="h-px w-10 bg-accent" />
            <span className="text-[11px] font-semibold uppercase tracking-brand text-accent">
              {branding.companyName}
            </span>
          </div>
          <div
            className="animate-rise mx-auto inline-block lg:mx-0"
            style={{ animationDelay: "120ms" }}
          >
            <div className="auth-float relative inline-block overflow-hidden">
              <CompanyMark
                variant="wordmark"
                imgClassName="block h-24 w-auto max-w-[560px] object-contain drop-shadow-[0_10px_36px_rgba(0,0,0,0.5)] sm:h-28 xl:h-36"
                imgStyle={INVERT_TO_CREAM}
                uploadedImgClassName="block h-24 w-auto max-w-[560px] object-contain drop-shadow-[0_10px_36px_rgba(0,0,0,0.5)] sm:h-28 xl:h-36"
                textClassName="font-display block text-5xl font-bold tracking-tight text-sidebar-ink drop-shadow-[0_10px_36px_rgba(0,0,0,0.5)] sm:text-6xl xl:text-7xl"
              />
              <span className="auth-sheen pointer-events-none absolute -inset-y-12 left-0 w-1/3 bg-gradient-to-r from-transparent via-white/35 to-transparent blur-2xl" />
            </div>
          </div>
          <p
            className="animate-rise mx-auto mt-9 max-w-lg text-[15.5px] leading-relaxed text-sidebar-ink-soft lg:mx-0"
            style={{ animationDelay: "240ms" }}
          >
            The operations workspace for the {shortCompanyName(branding.companyName)}{" "}
            team — projects, logistics, and people in one place.
          </p>
        </div>

        <div
          className="animate-rise w-full max-w-[348px]"
          style={{ animationDelay: "360ms" }}
        >
          <div
            className="relative overflow-hidden rounded-[28px] border border-white/45 bg-white/[0.85] dark:border-white/10 dark:bg-surface/[0.78] px-7 py-8 backdrop-blur-2xl backdrop-saturate-150"
            style={{
              boxShadow:
                "0 28px 70px -30px rgba(0,0,0,0.85), inset 0 1px 1px rgba(255,255,255,0.85), inset 0 -14px 30px rgba(255,255,255,0.10)",
            }}
          >
            <span className="pointer-events-none absolute -left-10 -top-14 h-40 w-48 rounded-full bg-white/45 blur-3xl" />
            <span className="pointer-events-none absolute -bottom-12 -right-10 h-32 w-40 rounded-full bg-white/15 blur-3xl" />
            <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/55 to-transparent" />

            <div className="relative">
              <div className="mb-1 flex items-center gap-2">
                <span className="h-px w-5 bg-accent" />
                <span className="text-[10px] font-semibold uppercase tracking-brand text-accent">
                  {eyebrow}
                </span>
              </div>
              <h1 className="font-display text-[25px] font-extrabold leading-tight tracking-tight text-ink">
                {title}
              </h1>
              <p className="mt-1.5 text-[12.5px] text-ink-secondary">{subtitle}</p>
              <div className="mt-7">{children}</div>
            </div>
          </div>
          <div className="mt-5 text-center text-[10px] uppercase tracking-brand text-sidebar-ink-soft lg:text-left">
            {year} {branding.companyName}
          </div>
        </div>
      </div>
    </div>
  );
}

function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <label className="mb-1.5 block text-[10px] font-semibold uppercase tracking-wider text-ink-secondary">
      {children}
    </label>
  );
}

function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "h-10 w-full rounded-md border border-border bg-surface px-3 text-[13px] text-ink outline-none transition-colors placeholder:text-ink-muted focus:border-primary focus:ring-2 focus:ring-primary/20",
        props.className
      )}
    />
  );
}

function PasswordInput(
  props: Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">,
) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <TextInput
        {...props}
        type={show ? "text" : "password"}
        className={cn(props.className, "pr-10")}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-label={show ? "Hide password" : "Show password"}
        title={show ? "Hide password" : "Show password"}
        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
        tabIndex={-1}
      >
        {show ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
      </button>
    </div>
  );
}

export function LoginScreen({ cover }: { cover?: EndedSession }) {
  const { login, verifyTotpLogin, openFailed, signInAsSomeoneElse } = useAuth();
  // Remember the account: pre-fill the last email that signed in on THIS device
  // (owner: "remember me remember 不到我的户口"). Only the email is stored, never
  // the password — so the operator doesn't retype their account every time.
  const [email, setEmail] = useState(() => {
    return cover ? cover.email : readRememberedEmail();
  });
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const { busy, err, accepted, run, startOver, edited } = useSignInStep();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [crew, setCrew] = useState(cover?.crew ?? false);
  const [crewRemember, setCrewRemember] = useState<boolean | null>(null);
  const onCrewTotp = (c: string, keep: boolean) => {
    setCrewRemember(keep);
    setChallenge(c);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setCrewRemember(null);
    await run(async () => {
      const res = await login(email, password, remember);
      if (res.kind === "totp") setChallenge(res.challenge);
    }, signInErrorMessage);
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    await run(
      () => verifyTotpLogin(challenge!, code.trim(), crewRemember ?? remember),
      (e) => signInStepMessage(e, "That code didn't work — try the current code or a backup code."),
    );
  }

  if (openFailed) return <CantReachScreen onOtherAccount={signInAsSomeoneElse} />;

  if (challenge) {
    return (
      <AuthShell
        eyebrow="Two-Factor"
        title="Enter your code"
        subtitle="Open your authenticator app and enter the 6-digit code. You can also use a backup code."
      >
        <form onSubmit={submitCode} className="space-y-4">
          <div>
            <FieldLabel>Authentication code</FieldLabel>
            <TextInput
              inputMode="text"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
                edited();
              }}
              placeholder="123456"
              required
              autoFocus
            />
          </div>
          {err && <SignInError>{err}</SignInError>}
          <Button variant="brass" className="w-full" disabled={busy}>
            {busy ? "Verifying…" : accepted ? "Try again" : "Verify"}
          </Button>
          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                setChallenge(null);
                setCode("");
                startOver();
              }}
              className="text-[11px] text-ink-secondary underline-offset-2 hover:text-accent hover:underline"
            >
              Back to sign in
            </button>
          </div>
        </form>
      </AuthShell>
    );
  }

  if (crew) {
    return (
      <AuthShell
        eyebrow="Crew Sign In"
        title={cover?.typed ? "Sign in to carry on" : "Staff code and PIN"}
        subtitle={cover ? endedText(cover) : "For drivers and helpers. Opens the delivery and project crew screens."}
      >
        <CrewPinForm onTotp={onCrewTotp} onBack={() => setCrew(false)} onOther={cover?.typed ? cover.onOther : undefined} />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      eyebrow="Sign In"
      title={cover?.typed ? "Sign in to carry on" : "Welcome back"}
      subtitle={cover ? endedText(cover) : "Enter your credentials to access the workspace."}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <FieldLabel>Email</FieldLabel>
          <TextInput
            type="email"
            name="email"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              edited();
            }}
            placeholder="you@houzscentury.com"
            required
            readOnly={cover?.typed}
            className={cover?.typed ? "bg-surface-2 text-ink-secondary" : undefined}
            autoFocus={!email}
          />
        </div>
        <div>
          <FieldLabel>Password</FieldLabel>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              edited();
            }}
            placeholder="••••••••"
            required
            autoFocus={!!email}
          />
          <div className="mt-2 flex items-center justify-between">
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] text-ink-secondary">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-3.5 w-3.5 accent-accent"
              />
              Remember me on this device
            </label>
            <a
              href="#forgot"
              onClick={(e) => {
                if (!cover) return;
                e.preventDefault();
                cover.onForgot();
              }}
              className="text-[11px] text-ink-secondary underline-offset-2 transition-colors hover:text-accent hover:underline"
            >
              Forgot password?
            </a>
          </div>
        </div>
        {err && <SignInError>{err}</SignInError>}
        <Button variant="brass" className="w-full" disabled={busy}>
          {busy ? "Signing in…" : accepted ? "Try again" : "Sign In"}
        </Button>
        <div className="text-center">
          <button
            type="button"
            onClick={() => {
              if (cover?.typed) {
                cover.onOther();
                return;
              }
              startOver();
              setCrew(true);
            }}
            className="text-[11px] text-ink-secondary underline-offset-2 hover:text-accent hover:underline"
          >
            {cover?.typed ? "Not you? Sign in with another account" : "Driver or helper? Sign in with staff code and PIN"}
          </button>
        </div>
        <div className="text-center">
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" className="text-[11px] text-ink-secondary underline underline-offset-2 hover:text-accent">
            Privacy policy
          </a>
        </div>
      </form>
    </AuthShell>
  );
}

function endedText(cover: EndedSession): string {
  return cover.typed ? "Your session ended. What you typed is still here." : "Your session ended. Please sign in again.";
}

function CantReachScreen({ onOtherAccount }: { onOtherAccount: () => void }) {
  const { busy, tryAgain } = useTryOpenAgain();
  return (
    <AuthShell
      eyebrow="No connection"
      title="Can't reach the ERP"
      subtitle="You are still signed in. Check your internet, then try again."
    >
      <Button type="button" variant="brass" className="w-full" disabled={busy} onClick={() => void tryAgain()}>
        {busy ? "Trying…" : "Try again"}
      </Button>
      <div className="mt-3 text-center">
        <button
          type="button"
          onClick={onOtherAccount}
          className="px-2 py-1 text-[12.5px] text-ink-secondary underline underline-offset-2 hover:text-accent"
        >
          Sign in with another account
        </button>
      </div>
      <p className="mt-3 text-center text-[12px] text-ink-secondary">If this keeps happening, let IT know.</p>
    </AuthShell>
  );
}

export function ForgotPasswordScreen({ onBack }: { onBack?: () => void }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [mailOut, setMailOut] = useState<string | null>(null);
  const goBack = (e: React.MouseEvent) => {
    if (!onBack) return;
    e.preventDefault();
    onBack();
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await api.post<{ notice?: string }>("/api/auth/forgot-password", {
        email: email.toLowerCase().trim(),
      });
      setMailOut(res.notice ?? null);
      setSent(true);
    } catch (e) {
      setErr(resetLinkErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const back = (
    <a
      href="#"
      onClick={goBack}
      className="mt-1 flex min-h-[48px] items-center justify-center rounded-2xl text-[16px] font-semibold text-primary underline-offset-2 hover:underline dark:text-primary-ink"
    >
      Back to sign in
    </a>
  );

  if (sent) {
    return (
      <PlainPage
        icon={mailOut ? <Mail size={28} strokeWidth={1.7} /> : <Check size={28} strokeWidth={1.9} />}
        title={mailOut ? "No email sent" : "Check your email"}
        subtitle={mailOut ?? `If an account exists for ${email || "that address"}, we've sent a reset link. It expires in 1 hour.`}
      >
        <div className="mt-6">{back}</div>
      </PlainPage>
    );
  }

  return (
    <PlainPage
      icon={<UserRound size={28} strokeWidth={1.7} />}
      title="Forgot your password?"
      subtitle="We email you a link to set a new one."
    >
      <form onSubmit={submit} className="mt-6 space-y-4">
        <div>
          <label htmlFor="forgot-email" className="mb-1.5 block text-[14px] font-semibold">Email</label>
          <input
            id="forgot-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@houzscentury.com"
            required
            autoFocus
            className="h-[54px] w-full rounded-2xl border border-border-strong bg-surface px-4 text-[16px] text-ink outline-none placeholder:text-ink-muted focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
        </div>
        {err && <SignInError>{err}</SignInError>}
        <div>
          <button type="submit" className={PRIMARY_BUTTON} disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
          {back}
        </div>
      </form>
    </PlainPage>
  );
}

function PlainPage({ icon, title, subtitle, children }: { icon: ReactNode; title: string; subtitle: string; children: ReactNode }) {
  const branding = useBranding();
  return (
    <div className="flex min-h-dvh flex-col bg-surface text-ink sm:items-center sm:justify-center sm:bg-bg sm:p-6">
      <main className="w-full flex-1 px-6 pb-6 pt-[calc(env(safe-area-inset-top)+40px)] sm:max-w-[440px] sm:flex-none sm:rounded-[26px] sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-stone">
        <IconTile tone="primary">{icon}</IconTile>
        <h1 className="text-[25px] font-bold leading-tight">{title}</h1>
        <p className="mt-2 text-[16px] leading-snug text-ink-secondary">{subtitle}</p>
        {children}
      </main>
      <div className="px-6 pb-[calc(env(safe-area-inset-bottom)+16px)] pt-2 text-center text-[12px] text-ink-secondary sm:pb-0 sm:pt-4">
        {todayMyt().slice(0, 4)} {branding.companyName}
      </div>
    </div>
  );
}

export function ForcedPasswordChangeScreen() {
  const { user, completePasswordChange, logout } = useAuth();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmNext, setConfirmNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const email = user?.email ?? "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (next !== confirmNext) {
      setErr("The two new passwords don't match.");
      return;
    }
    if (next === current) {
      setErr("Choose a password different from your current one.");
      return;
    }
    const strength = validatePasswordStrength(next, email);
    if (!strength.ok) {
      setErr(strength.error || "Password is too weak");
      return;
    }
    setBusy(true);
    try {
      await completePasswordChange(current, next);
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "We couldn't change your password. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      eyebrow="Security"
      title="Choose a new password"
      subtitle="Your administrator has asked you to set a new password before continuing. Enter your current password once more, then choose a new one."
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <FieldLabel>Current password</FieldLabel>
          <PasswordInput
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
            autoFocus
          />
        </div>
        <div>
          <FieldLabel>New password (min 12 chars)</FieldLabel>
          <PasswordInput
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            placeholder="Choose a strong password"
            required
          />
          <PasswordStrengthMeter password={next} email={email} />
        </div>
        <div>
          <FieldLabel>Confirm new password</FieldLabel>
          <PasswordInput
            autoComplete="new-password"
            value={confirmNext}
            onChange={(e) => setConfirmNext(e.target.value)}
            required
          />
        </div>
        {err && <div className="text-[11px] text-err">{err}</div>}
        <Button variant="brass" className="w-full" disabled={busy}>
          {busy ? "Saving…" : "Save new password"}
        </Button>
        <div className="text-center">
          <button
            type="button"
            onClick={() => void logout()}
            className="text-[11px] text-ink-secondary underline-offset-2 hover:text-accent hover:underline"
          >
            Sign out
          </button>
        </div>
      </form>
    </AuthShell>
  );
}

export function BootstrapScreen() {
  const { bootstrap } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const strength = validatePasswordStrength(password, email);
    if (!strength.ok) {
      setErr(strength.error || "Password is too weak");
      return;
    }
    setBusy(true);
    try {
      await bootstrap(email, name, password);
    } catch (e: any) {
      setErr(e?.message || "We couldn't create the owner account. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      eyebrow="First Run"
      title="Create the first owner"
      subtitle="No accounts exist yet. The first user becomes the workspace owner with full access."
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <FieldLabel>Your name</FieldLabel>
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jane Doe"
            required
            autoFocus
          />
        </div>
        <div>
          <FieldLabel>Email</FieldLabel>
          <TextInput
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="jane@houzscentury.com"
            required
          />
        </div>
        <div>
          <FieldLabel>Password (min 12 chars)</FieldLabel>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Choose a strong password"
            required
          />
          <PasswordStrengthMeter password={password} email={email} />
        </div>
        {err && <div className="text-[11px] text-err">{err}</div>}
        <Button variant="brass" className="w-full" disabled={busy}>
          {busy ? "Creating…" : "Create Owner Account"}
        </Button>
      </form>
    </AuthShell>
  );
}

function deadInviteText(status: number): string {
  if (status === 409) return "This invitation has already been used. Sign in with your email and password.";
  if (status === 410) return "This invitation has expired. Ask for a new link with your email address.";
  return "This link no longer works. A newer invitation may have been sent, so check your latest email, or ask for a new link.";
}

export function AcceptInviteScreen() {
  const { acceptInvite } = useAuth();
  const navigate = useNavigate();
  const { token: routeToken } = useParams<{ token: string }>();
  const baseUrl =
    (import.meta.env.VITE_API_URL as string) ||
    (import.meta.env.PROD ? "" : "https://autocount-sync-api.houzs-erp.workers.dev");
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ email: string; role_name: string } | null>(
    null
  );
  const [dead, setDead] = useState<string | null>(null);

  useEffect(() => {
    let t = routeToken ? decodeURIComponent(routeToken) : "";
    if (!t) {
      const m = window.location.hash.match(/invite=([^&]+)/);
      if (m) t = decodeURIComponent(m[1]);
    }
    if (!t) return;
    setToken(t);
    correlatedFetch(`${baseUrl}/api/auth/invite/${encodeURIComponent(t)}`)
      .then(async (r) => {
        if (!r.ok) {
          if (r.status === 404 || r.status === 409 || r.status === 410) setDead(deadInviteText(r.status));
          return;
        }
        const d = await consumeCorrelated(r, () => r.json() as Promise<{
          email: string;
          name: string | null;
          role_name: string;
        }>);
        setMeta({ email: d.email, role_name: d.role_name });
        if (d.name) setName(d.name);
      })
      .catch(() => {
      });
  }, [baseUrl, routeToken]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const strength = validatePasswordStrength(password, meta?.email);
    if (!strength.ok) {
      setErr(strength.error || "Password is too weak");
      return;
    }
    setBusy(true);
    try {
      await acceptInvite(token, name, password);
      navigate("/", { replace: true });
    } catch (e: any) {
      setErr(e?.message || "Couldn't accept invitation");
    } finally {
      setBusy(false);
    }
  }

  if (dead) {
    return (
      <AuthShell eyebrow="Join Workspace" title="Link unavailable" subtitle={dead}>
        <div className="space-y-3">
          <Button variant="brass" className="w-full" onClick={() => window.location.assign("/")}>
            Go to sign in
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => window.location.assign("/#forgot")}>
            Send me a new link
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      eyebrow="Join Workspace"
      title="Accept your invitation"
      subtitle={
        meta
          ? `You've been invited to join as ${meta.role_name}. Set your name and password to continue.`
          : "Open the link in your invitation email, then set your name and password."
      }
    >
      <form onSubmit={submit} className="space-y-4">
        {meta ? (
          <div className="rounded-md border border-border bg-bg/60 px-3 py-2.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-secondary">
              Email
            </div>
            <div className="text-[13px] font-semibold text-ink">
              {meta.email}
            </div>
            <div className="mt-1.5 inline-flex items-center gap-1.5 rounded bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-accent-ink">
              {meta.role_name}
            </div>
          </div>
        ) : (
          <div>
            <FieldLabel>Invitation code</FieldLabel>
            <TextInput
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="the end of your invitation link"
              className="font-mono text-[11px]"
              required
              autoFocus
            />
          </div>
        )}
        <div>
          <FieldLabel>Your name</FieldLabel>
          <TextInput
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jane Doe"
            required
            autoFocus={!!meta}
          />
        </div>
        <div>
          <FieldLabel>Choose a password (min 12 chars)</FieldLabel>
          <PasswordInput
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            required
          />
          <PasswordStrengthMeter password={password} email={meta?.email} />
        </div>
        {err && <div className="text-[11px] text-err">{err}</div>}
        <Button variant="brass" className="w-full" disabled={busy}>
          {busy ? "Joining…" : "Join Workspace"}
        </Button>
      </form>
    </AuthShell>
  );
}
