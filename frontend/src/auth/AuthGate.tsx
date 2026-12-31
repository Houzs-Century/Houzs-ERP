import { useEffect, useState, lazy, type ReactNode } from "react";
import { LazySlot } from "../components/LazySlot";
import { NotificationsProvider } from "../hooks/useNotifications";
import { headStartFailed, lazyPage } from "../lib/lazyPage";
import { setBusyCheck, setTypedTextCheck } from "../lib/unsavedWork";
import { useAuth } from "./AuthContext";
import {
  HOUZS_COMPANY_CODE,
  defaultBrandingForCompany,
  hostDefaultCompanyCode,
  shortCompanyName,
} from "../lib/branding";
import { useShellIsMobile } from "../mobile/useIsMobile";
import { phoneOnlyInApp } from "../mobile/phoneOnlyInApp";
import { useLocation } from "react-router-dom";

const MobileApp = lazyPage(() =>
  import("../mobile/MobileApp").then((m) => ({ default: m.MobileApp })),
);

/** Whether a phone gets the mobile shell: the mobile build exists for the base
 *  company only (owner: 2990 手机关闭). One home, shared with main.tsx's boot
 *  preload so the two can never pick different shells. */
export function mobileShellEnabled(isMobile: boolean): boolean {
  const mobileEnabled = isMobile && hostDefaultCompanyCode() === HOUZS_COMPANY_CODE;
  return mobileEnabled;
}

/** Start the phone shell's chunk at boot, in parallel with /api/auth/me, rather
 *  than after it (main.tsx, signed-in phone sessions only). */
export function preloadMobileApp(): void {
  void MobileApp.preload().catch(headStartFailed);
}
const AiConnect = lazyPage(() => import("../pages/AiConnect").then((m) => ({ default: m.AiConnect })));
const AiConnector = lazyPage(() => import("../pages/AiConnector").then((m) => ({ default: m.AiConnector })));

const MobileLogin = lazyPage(() =>
  import("../mobile/MobileLogin").then((m) => ({ default: m.MobileLogin })),
);

const SessionCover = lazyPage(() =>
  import("./SessionCover").then((m) => ({ default: m.SessionCover })),
);

const LoginScreen = lazy(() =>
  import("./AuthScreens").then((m) => ({ default: m.LoginScreen })),
);
const ForgotPasswordScreen = lazy(() =>
  import("./AuthScreens").then((m) => ({ default: m.ForgotPasswordScreen })),
);
const BootstrapScreen = lazy(() =>
  import("./AuthScreens").then((m) => ({ default: m.BootstrapScreen })),
);
const AcceptInviteScreen = lazy(() =>
  import("./AuthScreens").then((m) => ({ default: m.AcceptInviteScreen })),
);
const ForcedPasswordChangeScreen = lazy(() =>
  import("./AuthScreens").then((m) => ({ default: m.ForcedPasswordChangeScreen })),
);

function AuthSplash() {
  return (
    <div className="paper-grain flex min-h-screen items-center justify-center">
      <div className="font-display text-[12px] uppercase tracking-brand text-ink-muted">
        {hostDefaultCompanyCode() === HOUZS_COMPANY_CODE
          ? "Houzs Century"
          : shortCompanyName(
              defaultBrandingForCompany(hostDefaultCompanyCode()).companyName,
            )}{" "}
        · Loading
      </div>
    </div>
  );
}

const COVER_READY_AFTER_MS = 10_000;

export function AuthGate({ children }: { children: ReactNode }) {
  const { user, ended } = useAuth();
  // The mobile build exists ONLY for HOUZS (the owner's phone design). 2990 (and
  // any other company) has no mobile UI, so on the 2990 host we fall back to the
  // desktop app even on phones — "2990 手机关闭".
  const phone = mobileShellEnabled(useShellIsMobile() || phoneOnlyInApp(user));
  const signedIn = user !== null;
  useEffect(() => {
    if (!signedIn) return;
    let gone = false;
    let stopWatching: (() => void) | null = null;
    // eslint-disable-next-line houzs/no-imperative-timers -- a real delay, cleared below: the sign-in cover is fetched after the first page has had the connection to itself
    const timer = setTimeout(() => {
      void SessionCover.preload().catch(headStartFailed);
      if (phone) void MobileLogin.preload().catch(headStartFailed);
      void Promise.all([import("../mobile/workInProgress"), import("../lib/appBusy")]).then(([work, busy]) => {
        if (gone) return;
        stopWatching = work.watchFields();
        setTypedTextCheck(() => work.hasTypedFormText() || work.hasPickedFiles());
        setBusyCheck(busy.isPersonBusy);
      }).catch(headStartFailed);
    }, COVER_READY_AFTER_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
      stopWatching?.();
    };
  }, [signedIn, phone]);
  return (
    <>
      <Gate mobileEnabled={phone}>{children}</Gate>
      {ended && (
        <LazySlot resetKey="session-cover" fallback={<div className="fixed inset-0 z-[2147483000] bg-sidebar" />}>
          <SessionCover Phone={phone ? MobileLogin : null} />
        </LazySlot>
      )}
    </>
  );
}

function Gate({ mobileEnabled, children }: { mobileEnabled: boolean; children: ReactNode }) {
  const { user, loading, hasUsers, ended } = useAuth();
  const { pathname, search } = useLocation();
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const slotKey = (screen: string) => `authgate:${screen}:${hash}`;

  if (loading) {
    return <AuthSplash />;
  }

  if (hasUsers === false) {
    return (
      <LazySlot resetKey={slotKey("bootstrap")} fallback={<AuthSplash />}>
        <BootstrapScreen />
      </LazySlot>
    );
  }

  if (!user) {
    if (hash.startsWith("#invite=")) {
      return (
        <LazySlot resetKey={slotKey("invite")} fallback={<AuthSplash />}>
          <AcceptInviteScreen />
        </LazySlot>
      );
    }
    if (hash === "#forgot") {
      return (
        <LazySlot resetKey={slotKey("forgot")} fallback={<AuthSplash />}>
          <ForgotPasswordScreen />
        </LazySlot>
      );
    }
    return mobileEnabled ? (
      <LazySlot resetKey={slotKey("login-mobile")} fallback={null}>
        <MobileLogin />
      </LazySlot>
    ) : (
      <LazySlot resetKey={slotKey("login")} fallback={<AuthSplash />}>
        <LoginScreen />
      </LazySlot>
    );
  }

  if (user.password_change_required && !ended) {
    return (
      <LazySlot resetKey={slotKey("password-change")} fallback={<AuthSplash />}>
        <ForcedPasswordChangeScreen />
      </LazySlot>
    );
  }

  if (pathname === "/ai-connect") {
    return (
      <LazySlot resetKey={slotKey("ai-connect")} fallback={<AuthSplash />}>
        <AiConnect />
      </LazySlot>
    );
  }
  if (mobileEnabled && pathname === "/ai-connector" && !new URLSearchParams(search).has("approvals")) {
    return (
      <LazySlot resetKey={slotKey("ai-connector-mobile")} fallback={<AuthSplash />}>
        <div className="min-h-screen bg-surface-dim">
          <AiConnector />
        </div>
      </LazySlot>
    );
  }

  return (
    <NotificationsProvider>
      {mobileEnabled ? (
        <LazySlot resetKey={slotKey("shell-mobile")} fallback={null}>
          <MobileApp />
        </LazySlot>
      ) : (
        children
      )}
    </NotificationsProvider>
  );
}
