import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { signInErrorMessage, signInStepMessage } from "../auth/loginErrors";
import { useSignInStep, useTryOpenAgain } from "../auth/useSignInStep";
import { CrewPinForm } from "../auth/CrewPinForm";
import type { EndedSession } from "../auth/endedSession";
import { AmbientSnow } from "../components/AmbientSnow";
import { readRememberedEmail } from "../lib/rememberedEmail";
import {
  HOUZS_COMPANY_CODE,
  defaultBrandingForCompany,
  hostDefaultCompanyCode,
  shortCompanyName,
} from "../lib/branding";
import "./mobile.css";
import { PRIVACY_POLICY_URL } from "../lib/privacyPolicy";

/** Mobile login — 1:1 with the owner's design: dark surface, drifting aurora
 *  glows, ambient snow particles, staggered entrance. Wired to the real auth:
 *  Remember me persists the email, Forgot password opens the reset flow, Sign in
 *  authenticates (incl. 2FA challenge). */
export function MobileLogin({ cover }: { cover?: EndedSession }) {
  const { login, verifyTotpLogin, openFailed, signInAsSomeoneElse } = useAuth();
  const [email, setEmail] = useState(() => (cover ? cover.email : readRememberedEmail()));
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const { busy, err, accepted, run, startOver, edited } = useSignInStep();
  const reopen = useTryOpenAgain();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [crew, setCrew] = useState(cover?.crew ?? false);
  const [crewRemember, setCrewRemember] = useState<boolean | null>(null);

  async function onSignIn() {
    if (busy) return;
    setCrewRemember(null);
    await run(async () => {
      const res = await login(email.trim(), password, remember);
      if (res.kind === "totp") setChallenge(res.challenge);
    }, signInErrorMessage);
  }

  async function onVerify() {
    if (busy || !challenge) return;
    await run(
      () => verifyTotpLogin(challenge, code.trim(), crewRemember ?? remember),
      (e) => signInStepMessage(e, "That code didn't work — try the current code or a backup code."),
    );
  }

  const labelStyle: React.CSSProperties = { display: "block", fontSize: 10, fontWeight: 700, letterSpacing: ".1em", textTransform: "uppercase", color: "rgba(231,234,228,.55)", marginBottom: 6 };
  const inputStyle: React.CSSProperties = { width: "100%", background: "rgba(255,255,255,.07)", border: "1px solid rgba(231,234,228,.18)", borderRadius: 12, padding: "13px 14px", color: "#fff", fontFamily: "inherit", fontSize: 16, outline: "none" };
  const errorStyle: React.CSSProperties = { marginTop: 12, fontSize: 13.5, lineHeight: 1.45, color: "#f3b0a6", background: "rgba(226,75,74,.12)", border: "1px solid rgba(226,75,74,.3)", borderRadius: 10, padding: "11px 13px" };
  const delay = (i: number): React.CSSProperties => ({ animationDelay: `${0.05 + i * 0.07}s` });

  const loginCompanyCode = hostDefaultCompanyCode();
  const isHouzsHost = loginCompanyCode === HOUZS_COMPANY_CODE;
  const loginCompanyName = isHouzsHost
    ? "Houzs Century"
    : shortCompanyName(defaultBrandingForCompany(loginCompanyCode).companyName);

  return (
    <div className="hz-m" style={{ position: "fixed", inset: 0, background: "var(--dark)", overflow: "hidden" }}>
      <div className="hz-glow" style={{ position: "absolute", right: -70, top: -50, width: 260, height: 260, borderRadius: "50%", background: "radial-gradient(circle,rgba(22,105,95,.5),transparent 70%)", pointerEvents: "none" }} />
      <div className="hz-glow hz-glow-b" style={{ position: "absolute", left: -90, bottom: -30, width: 220, height: 220, borderRadius: "50%", background: "radial-gradient(circle,rgba(161,106,46,.22),transparent 70%)", pointerEvents: "none" }} />
      <AmbientSnow />

      <div style={{ position: "relative", zIndex: 1, height: "100%", overflowY: "auto", display: "flex", flexDirection: "column", padding: "34px 28px", maxWidth: 460, margin: "0 auto" }}>
        <div className="appicon hz-lg-item" style={{ ...delay(0), width: 70, height: 70, flexShrink: 0, marginTop: "auto", borderRadius: 20, background: "linear-gradient(160deg,#23242a,#0e0f12)", marginBottom: 22, boxShadow: "inset 0 0 0 1px rgba(216,168,90,.16)" }}>
          {isHouzsHost ? (
            <img src="/logo-hc-mark.png" alt={loginCompanyName} style={{ width: 36, height: 36, objectFit: "contain", filter: "brightness(0) invert(1)" }} />
          ) : (
            <span style={{ fontSize: 20, fontWeight: 800, color: "#fff" }}>{loginCompanyName.slice(0, 2)}</span>
          )}
        </div>
        <div className="hz-lg-item" style={{ ...delay(1), fontSize: 26, fontWeight: 800, color: "#fff" }}>{loginCompanyName}</div>
        <div className="hz-lg-item" style={{ ...delay(1), fontSize: 8.5, fontWeight: 700, letterSpacing: ".34em", color: "var(--gold)", marginTop: 6 }}>ERP · MOBILE</div>
        <div className="hz-lg-item" style={{ ...delay(2), fontSize: 14.5, color: "rgba(231,234,228,.78)", marginTop: 24, lineHeight: 1.5 }}>
          {openFailed ? (
            <>
              <div style={{ fontSize: 20, fontWeight: 800, color: "#fff", lineHeight: 1.3, marginBottom: 8 }}>Can't reach the ERP</div>
              You are still signed in. Check your internet, then try again.
            </>
          ) : challenge ? "Enter the 6-digit code from your authenticator app, or a backup code" : cover ? (
            <>
              <div style={{ fontSize: 20, fontWeight: 800, color: "#fff", lineHeight: 1.3, marginBottom: 8 }}>Your session ended</div>
              {cover.typed ? "What you typed is still here. Sign in to go back to it." : "Please sign in again."}
            </>
          ) : crew ? (
            <>
              <div style={{ fontSize: 22, fontWeight: 800, color: "#fff", lineHeight: 1.3, marginBottom: 6 }}>Staff code and PIN</div>
              For drivers and helpers.
            </>
          ) : "Sign in to your workspace"}
        </div>

        {openFailed ? (
          <>
            <button type="button" onClick={() => void reopen.tryAgain()} disabled={reopen.busy} className="hz-lg-item lg-btn" style={{ ...delay(3), width: "100%", marginTop: 18, textAlign: "center", fontSize: 15, fontWeight: 800, color: "#fff", background: "var(--teal)", border: "none", borderRadius: 13, padding: 15, cursor: reopen.busy ? "default" : "pointer", fontFamily: "inherit", opacity: reopen.busy ? 0.7 : 1 }}>
              {reopen.busy ? "Trying…" : "Try again"}
            </button>
            <button type="button" onClick={signInAsSomeoneElse} style={{ width: "100%", marginTop: 12, padding: 8, background: "none", border: "none", color: "var(--gold)", fontSize: 13.5, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
              Sign in with another account
            </button>
          </>
        ) : !challenge && crew ? (
          <div className="hz-lg-item" style={{ ...delay(3), marginTop: 18, background: "var(--hz-c-surface)", borderRadius: 20, padding: 18 }}>
            <CrewPinForm onTotp={(c, keep) => { setCrewRemember(keep); setChallenge(c); setCrew(false); }} onBack={() => setCrew(false)} onOther={cover?.typed ? cover.onOther : undefined} />
          </div>
        ) : !challenge ? (
          <>
            <div className="hz-lg-item" style={{ ...delay(3), display: "flex", flexDirection: "column", gap: 13, marginTop: 18 }}>
              <label style={{ display: "block" }}>
                <span style={labelStyle}>Email</span>
                <input value={email} onChange={(e) => { setEmail(e.target.value); edited(); }} name="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" inputMode="email"
                  onKeyDown={(e) => { if (e.key === "Enter") document.getElementById("hz-pw")?.focus(); }} readOnly={cover?.typed} style={cover?.typed ? { ...inputStyle, color: "rgba(231,234,228,.6)" } : inputStyle} placeholder="you@houzscentury.com" />
              </label>
              <label style={{ display: "block" }}>
                <span style={labelStyle}>Password</span>
                <div style={{ position: "relative" }}>
                  <input id="hz-pw" type={showPw ? "text" : "password"} value={password} onChange={(e) => { setPassword(e.target.value); edited(); }} name="password" autoComplete="current-password"
                    onKeyDown={(e) => { if (e.key === "Enter") onSignIn(); }} style={{ ...inputStyle, paddingRight: 44 }} placeholder="••••••••" />
                  <button
                    type="button"
                    onClick={() => setShowPw((s) => !s)}
                    aria-label={showPw ? "Hide password" : "Show password"}
                    title={showPw ? "Hide password" : "Show password"}
                    tabIndex={-1}
                    style={{
                      position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)",
                      width: 32, height: 32, display: "inline-flex", alignItems: "center", justifyContent: "center",
                      background: "transparent", border: "none", borderRadius: 6, cursor: "pointer",
                      color: "rgba(231,234,228,.6)",
                    }}
                  >
                    {showPw ? <EyeOff size={16} strokeWidth={1.75} /> : <Eye size={16} strokeWidth={1.75} />}
                  </button>
                </div>
              </label>
            </div>
            <div className="hz-lg-item" style={{ ...delay(4), display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 3 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", userSelect: "none" }}>
                <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} style={{ width: 17, height: 17, accentColor: "var(--teal)", cursor: "pointer" }} />
                <span style={{ fontSize: 12.5, color: "rgba(231,234,228,.72)" }}>Remember me</span>
              </label>
              <button type="button" onClick={() => { if (cover) cover.onForgot(); else window.location.hash = "#forgot"; }} style={{ minHeight: 44, padding: "0 0 0 12px", background: "none", border: "none", fontFamily: "inherit", fontSize: 13, fontWeight: 600, color: "var(--gold)", cursor: "pointer" }}>Forgot password?</button>
            </div>
            {err && <div role="alert" className="hz-lg-item" style={{ ...delay(4), ...errorStyle }}>{err}</div>}
            <button onClick={onSignIn} disabled={busy} className="hz-lg-item lg-btn" style={{ ...delay(5), width: "100%", marginTop: 18, textAlign: "center", fontSize: 15, fontWeight: 800, color: "#fff", background: "var(--teal)", border: "none", borderRadius: 13, padding: 15, cursor: busy ? "default" : "pointer", fontFamily: "inherit", opacity: busy ? 0.7 : 1 }}>
              {busy ? "Signing in…" : accepted ? "Try again" : "Sign in"}
            </button>
            <button type="button" onClick={() => { if (cover?.typed) { cover.onOther(); return; } startOver(); setCrew(true); }} style={{ width: "100%", minHeight: 48, marginTop: 8, padding: "6px 8px", background: "none", border: "none", color: "var(--gold)", fontSize: 13.5, fontWeight: 600, lineHeight: 1.5, cursor: "pointer", fontFamily: "inherit" }}>
              {cover?.typed ? "Not you? Sign in with another account" : (
                <>
                  <span style={{ display: "block", fontWeight: 400, color: "rgba(231,234,228,.72)" }}>Driver or helper?</span>{" "}
                  <span style={{ display: "block" }}>Sign in with staff code and PIN</span>
                </>
              )}
            </button>
          </>
        ) : (
          <>
            <div className="hz-lg-item" style={{ ...delay(3), marginTop: 18 }}>
              <input className="fld-big" value={code} onChange={(e) => { setCode(e.target.value); edited(); }} inputMode="text" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" aria-label="Authentication code" autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") onVerify(); }} style={{ ...inputStyle, textAlign: "center", letterSpacing: ".2em", fontSize: 20 }} placeholder="123456" />
            </div>
            {err && <div role="alert" style={errorStyle}>{err}</div>}
            <button onClick={onVerify} disabled={busy} style={{ width: "100%", marginTop: 18, textAlign: "center", fontSize: 15, fontWeight: 800, color: "#fff", background: "var(--teal)", border: "none", borderRadius: 13, padding: 15, cursor: "pointer", fontFamily: "inherit", opacity: busy ? 0.7 : 1 }}>
              {busy ? "Verifying…" : accepted ? "Try again" : "Verify"}
            </button>
            <button onClick={() => { setChallenge(null); setCode(""); startOver(); }} style={{ width: "100%", marginTop: 10, background: "none", border: "none", color: "rgba(231,234,228,.55)", fontSize: 12.5, cursor: "pointer", fontFamily: "inherit" }}>Back</button>
          </>
        )}

        <div className="hz-lg-item" style={{ ...delay(6), display: "flex", alignItems: "center", gap: 9, marginTop: 22 }}>
          <span style={{ flex: 1, height: 1, background: "rgba(231,234,228,.12)" }} />
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: ".14em", textTransform: "uppercase", color: "rgba(231,234,228,.6)" }}>{isHouzsHost ? "Houzs ERP" : `${loginCompanyName} ERP`}</span>
          <span style={{ flex: 1, height: 1, background: "rgba(231,234,228,.12)" }} />
        </div>
        {openFailed ? (
          <div className="hz-lg-item" style={{ ...delay(6), textAlign: "center", fontSize: 12.5, color: "rgba(231,234,228,.6)", marginTop: 12, marginBottom: "auto", lineHeight: 1.5 }}>
            If this keeps happening, let IT know.
          </div>
        ) : (
        <div className="hz-lg-item" style={{ ...delay(6), textAlign: "center", fontSize: 12, color: "rgba(231,234,228,.65)", marginTop: 12, marginBottom: "auto", lineHeight: 1.5, textWrap: "balance" }}>
          Your home screen is tailored to your position once you sign in.
          <br />
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer" style={{ display: "inline-block", padding: "13px 16px", color: "inherit", textDecoration: "underline" }}>Privacy policy</a>
        </div>
        )}
      </div>
    </div>
  );
}
