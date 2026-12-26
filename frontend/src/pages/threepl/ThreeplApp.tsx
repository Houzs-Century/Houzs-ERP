import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { threeplApi, threeplToken, ThreeplApiError, type Me } from "./api";
import { DeliveriesPage } from "./DeliveriesPage";
import { ThreeplPassword } from "./ThreeplPassword";

const INPUT = "h-10 w-full rounded-md border border-border bg-surface px-3 text-[13px] text-ink outline-none placeholder:text-ink-muted focus:border-primary";
const PRIMARY = "inline-flex h-10 w-full items-center justify-center rounded-md bg-primary text-[13px] font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";
const TEXT_LINK = "text-[12px] font-semibold text-primary hover:underline";

function AuthFrame({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-bg px-4 py-10 font-body text-ink">
      <div className="w-full max-w-[400px]">
        <div className="mb-5 text-center text-[11px] font-semibold uppercase tracking-wider text-ink-muted">3PL delivery pages</div>
        <div className="rounded-xl border border-border bg-surface p-6 shadow-sm">
          <h1 className="m-0 text-[18px] font-bold">{title}</h1>
          {intro && <p className="m-0 mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">{intro}</p>}
          <div className="mt-5">{children}</div>
        </div>
        <p className="mt-4 text-center text-[11.5px] text-ink-muted">Cannot sign in? Ask your contact at the company for a new link.</p>
      </div>
    </div>
  );
}

function Field({ label, ...rest }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-semibold">{label}</span>
      <input {...rest} className={INPUT} />
    </label>
  );
}

const Alert = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="rounded-md border border-err/30 bg-err-bg px-3 py-2 text-[12.5px] text-err">{children}</div>
);
const Notice = ({ children }: { children: ReactNode }) => (
  <div role="status" className="rounded-md border border-synced/30 bg-synced/10 px-3 py-2 text-[12.5px] text-ink">{children}</div>
);

const message = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function LoginPage({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const location = useLocation();
  const state = (location.state as { email?: string; notice?: string } | null) ?? {};
  const [email, setEmail] = useState(state.email ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) { setError("Enter your email and password."); return; }
    setBusy(true);
    setError(null);
    try {
      const out = await threeplApi.signIn(email, password);
      threeplToken.set(out.token);
      onSignedIn(out.me);
    } catch (err) {
      setError(message(err, "Could not sign in."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AuthFrame title="Sign in" intro="See the deliveries on your own lorries and set the delivery date.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {state.notice && <Notice>{state.notice}</Notice>}
        <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <div>
          <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="mt-1.5 text-right"><Link to="/3pl/forgot" state={{ email }} className={TEXT_LINK}>Forgot password?</Link></div>
        </div>
        {error && <Alert>{error}</Alert>}
        <button type="submit" className={PRIMARY} disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
      </form>
    </AuthFrame>
  );
}

function ForgotPage() {
  const location = useLocation();
  const [email, setEmail] = useState((location.state as { email?: string } | null)?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await threeplApi.forgot(email.trim());
      setSent(true);
    } catch (err) {
      setError(message(err, "The link could not be asked for. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  };
  const back = <Link to="/3pl/login" state={{ email: email.trim() }} className={TEXT_LINK}>Back to sign in</Link>;
  if (sent) {
    return (
      <AuthFrame title="Check your email">
        <Notice>If this email is registered, we have tried to send a reset link. If none arrives in a few minutes, ask your Houzs contact to send one. Look in your spam folder too.</Notice>
        <div className="mt-4 text-center">{back}</div>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title="Forgot password" intro="Enter the email you sign in with. We email you a link to choose a new password.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label="Email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        {error && <Alert>{error}</Alert>}
        <button type="submit" className={PRIMARY} disabled={busy || !email.trim()}>{busy ? "Sending" : "Send link"}</button>
      </form>
      <div className="mt-4 text-center">{back}</div>
    </AuthFrame>
  );
}

function readLinkToken(): string {
  const m = /[#&]t=([^&]+)/.exec(window.location.hash);
  return m ? decodeURIComponent(m[1]!) : "";
}

function SetPasswordPage({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const navigate = useNavigate();
  const [token] = useState(readLinkToken);
  // The secret leaves the address bar only after the page is on screen. React may run the
  // line above, throw that render away and run it again, and the second run must still find it.
  // Follow-up to PR #6585: stripping it while reading left invited people with "not complete".
  useEffect(() => {
    if (token) window.history.replaceState(null, "", window.location.pathname);
  }, [token]);
  const [who, setWho] = useState<{ name: string; email: string; purpose: string } | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (!token) { setInvalid("This link is not complete. Open the link you were sent again, or ask for a new one."); return; }
    threeplApi.readLink(token).then(
      (w) => { if (alive) setWho(w); },
      (e: unknown) => { if (alive) setInvalid(message(e, "This link is no longer valid.")); },
    );
    return () => { alive = false; };
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !who) return;
    if (password !== again) { setError("The two passwords are not the same."); return; }
    setBusy(true);
    setError(null);
    try {
      const out = await threeplApi.useLink(token, password);
      if (out.token && out.me) {
        threeplToken.set(out.token);
        onSignedIn(out.me);
        return;
      }
      threeplToken.clear();
      navigate("/3pl/login", { replace: true, state: { email: out.email, notice: "Your password is set. Sign in with it." } });
    } catch (err) {
      setError(message(err, "The password could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  if (invalid) {
    return (
      <AuthFrame title="This link cannot be used">
        <p className="m-0 text-[12.5px] text-ink-secondary">{invalid}</p>
        <div className="mt-4"><Link to="/3pl/forgot" className={TEXT_LINK}>Ask for a new link</Link></div>
      </AuthFrame>
    );
  }
  if (!who) return <AuthFrame title="Checking your link"><p className="m-0 text-[12.5px] text-ink-muted">One moment.</p></AuthFrame>;
  return (
    <AuthFrame
      title={who.purpose === "reset" ? "Choose a new password" : "Choose your password"}
      intro={<>For <span className="font-semibold text-ink">{who.name}</span> ({who.email}). This link works once.</>}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label="Password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        <Field label="Password again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        <p className="m-0 text-[11.5px] text-ink-muted">Use at least 10 characters. A few words together are strong and easy to remember.</p>
        {error && <Alert>{error}</Alert>}
        <button type="submit" className={PRIMARY} disabled={busy || !password || !again}>{busy ? "Saving" : "Save password"}</button>
      </form>
    </AuthFrame>
  );
}

function Shell({ me, onSignOut, children }: { me: Me; onSignOut: () => void; children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] flex-col bg-bg font-body text-ink">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-4">
        <div className="min-w-0">
          <div className="truncate text-[14px] font-bold">{me.threepl.name}</div>
          <div className="text-[11px] text-ink-muted">Deliveries</div>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden text-[12px] text-ink-secondary sm:inline">{me.user.name}</span>
          <Link to="/3pl/password" className="inline-flex h-8 items-center rounded-md border border-border px-3 text-[12px] font-semibold text-ink-secondary hover:bg-bg">Password</Link>
          <button type="button" onClick={onSignOut} className="h-8 rounded-md border border-border px-3 text-[12px] font-semibold text-ink-secondary hover:bg-bg">Sign out</button>
        </div>
      </header>
      <main className="min-h-0 flex-1 p-3 sm:p-4">{children}</main>
    </div>
  );
}

export function ThreeplApp() {
  const navigate = useNavigate();
  const location = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<"checking" | "out" | "in" | "error">(() => (threeplToken.get() ? "checking" : "out"));
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!threeplToken.get()) { setState("out"); return; }
    let alive = true;
    threeplApi.me().then(
      (m) => { if (alive) { setMe(m); setState("in"); } },
      (e: unknown) => {
        if (!alive) return;
        if (e instanceof ThreeplApiError && e.status === 401) { threeplToken.clear(); setState("out"); } else setState("error");
      },
    );
    return () => { alive = false; };
  }, [nonce]);

  const signedIn = (m: Me) => { setMe(m); setState("in"); navigate("/3pl", { replace: true }); };
  const signOut = async () => {
    await threeplApi.signOut().catch((e: unknown) => { console.warn("[3pl] sign out did not reach the server:", e instanceof Error ? e.message : e); });
    threeplToken.clear();
    setMe(null);
    setState("out");
    navigate("/3pl/login", { replace: true });
  };
  const expired = (notice = "Please sign in again.") => { threeplToken.clear(); setMe(null); setState("out"); navigate("/3pl/login", { replace: true, state: { notice } }); };

  return (
    <Routes>
      <Route path="/3pl/setup" element={<SetPasswordPage onSignedIn={signedIn} />} />
      <Route path="/3pl/forgot" element={<ForgotPage />} />
      <Route path="/3pl/login" element={state === "in" && me ? <Navigate to="/3pl" replace /> : <LoginPage onSignedIn={signedIn} />} />
      <Route
        path="*"
        element={
          state === "checking" ? <AuthFrame title="One moment"><p className="m-0 text-[12.5px] text-ink-muted">Opening your deliveries.</p></AuthFrame>
          : state === "error" ? (
            <AuthFrame title="Could not open the page">
              <button type="button" className={PRIMARY} onClick={() => { setState("checking"); setNonce((n) => n + 1); }}>Try again</button>
            </AuthFrame>
          )
          : state === "in" && me ? (
            <Shell me={me} onSignOut={() => void signOut()}>
              {location.pathname === "/3pl/password" ? <ThreeplPassword onExpired={expired} /> : <DeliveriesPage onExpired={expired} />}
            </Shell>
          )
          : <Navigate to="/3pl/login" replace />
        }
      />
    </Routes>
  );
}
