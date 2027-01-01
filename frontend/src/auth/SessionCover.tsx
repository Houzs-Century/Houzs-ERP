import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { LazySlot } from "../components/LazySlot";
import { DialogProvider, useDialog } from "../hooks/useDialog";
import { useToast } from "../hooks/useToast";
import { pinPlace } from "../lib/leaveGuard";
import { signedInAgain } from "../lib/sessionHold";
import { useAuth } from "./AuthContext";
import { ForcedPasswordChangeScreen, ForgotPasswordScreen, LoginScreen } from "./AuthScreens";
import type { SignInScreen } from "./endedSession";

const HIDE_THE_PAGE =
  "body > :not([data-session-cover], [data-system-upgrade]), body > :not([data-session-cover], [data-system-upgrade]) * { visibility: hidden !important; }";
const KEYS = ["keydown", "keyup", "keypress", "paste"] as const;

function Screens({ Phone }: { Phone: SignInScreen | null }) {
  const { user, ended, signInAsSomeoneElse } = useAuth();
  const dialog = useDialog();
  const [forgot, setForgot] = useState(false);
  if (!user || !ended) return null;
  if (user.password_change_required) return <ForcedPasswordChangeScreen />;
  if (forgot) return <ForgotPasswordScreen onBack={() => setForgot(false)} />;

  const askOther = async () => {
    const goOn = await dialog.confirm({
      title: "Sign in with another account?",
      message: `What ${user.name || user.email} typed on this page has not been saved. If you go on, it is lost.`,
      confirmLabel: "Discard and go on",
      cancelLabel: "Go back",
      danger: true,
    });
    if (goOn) signInAsSomeoneElse();
  };
  const Screen = Phone ?? LoginScreen;
  return (
    <Screen
      cover={{
        typed: ended.typed,
        crew: user.session_origin === "field",
        email: user.email,
        onForgot: () => setForgot(true),
        onOther: () => void askOther(),
      }}
    />
  );
}

export function SessionCover({ Phone }: { Phone: SignInScreen | null }) {
  const typed = useAuth().ended?.typed ?? false;
  const toast = useToast();
  const waiting = useRef(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);

  useEffect(() => pinPlace(), []);

  useEffect(() => {
    if (waiting.current) return;
    waiting.current = true;
    void signedInAgain().then(() => {
      if (typed) toast.success("Signed in again. This page is not saved yet.");
    });
  }, [typed, toast]);

  useEffect(() => {
    if (!host) return;
    if (!host.contains(document.activeElement)) host.focus();
    const keepFromPage = (e: Event) => {
      if (!(e.target instanceof Node && host.contains(e.target))) e.stopPropagation();
    };
    for (const key of KEYS) window.addEventListener(key, keepFromPage, true);
    return () => {
      for (const key of KEYS) window.removeEventListener(key, keepFromPage, true);
    };
  }, [host]);

  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return createPortal(
    <div
      ref={setHost}
      data-session-cover
      tabIndex={-1}
      className="fixed inset-0 z-[2147483000] overflow-y-auto overscroll-contain bg-sidebar outline-none"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") host?.querySelector<HTMLElement>('button[aria-label="Close"]')?.click();
      }}
      onKeyUp={stop}
      onPaste={stop}
    >
      <style>{HIDE_THE_PAGE}</style>
      {host && (
        <DialogProvider container={host}>
          <LazySlot resetKey="session-sign-in" fallback={null}>
            <Screens Phone={Phone} />
          </LazySlot>
        </DialogProvider>
      )}
    </div>,
    document.body,
  );
}
