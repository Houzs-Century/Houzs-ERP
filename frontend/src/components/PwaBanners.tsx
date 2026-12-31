import { lazy, useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { LazySlot } from "./LazySlot";
import { useBranding } from "../hooks/useBranding";
import {
  onInstallAvailability,
  onOnline,
  promptInstall,
  isStandalone,
} from "../pwa";
import { shouldShowPwaPrompt } from "./pwaDismissal";

const InstallCard = lazy(() => import("./InstallCard").then((m) => ({ default: m.InstallCard })));

const DISMISS_KEY = "pwa:install:dismissed-at";
const NAG_AFTER_DAYS = 7;

/** On phones this is also what loads the company identity the PDFs are drawn with: nothing else there asks for it at start. */
export function PwaBanners() {
  useBranding();
  const [canInstall, setCanInstall] = useState(false);
  const [online, setOnline] = useState(true);
  const [showInstall, setShowInstall] = useState(false);

  useEffect(() => onInstallAvailability(setCanInstall), []);
  useEffect(() => onOnline(setOnline), []);

  useEffect(() => {
    if (!canInstall || isStandalone()) {
      setShowInstall(false);
      return;
    }
    try {
      setShowInstall(shouldShowPwaPrompt(DISMISS_KEY, NAG_AFTER_DAYS));
    } catch {
      setShowInstall(true);
    }
  }, [canInstall]);

  function dismissInstall() {
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
    setShowInstall(false);
  }

  async function install() {
    const outcome = await promptInstall();
    if (outcome !== "unavailable") setShowInstall(false);
  }

  return (
    <>
      {!online && (
        <div
          className="fixed left-1/2 top-3 z-[100] flex -translate-x-1/2 items-center gap-2 rounded-full border border-warning-text/40 bg-warning-bg px-3 py-1.5 text-[11px] font-semibold text-warning-text shadow-lg"
          role="status"
          aria-live="polite"
        >
          <WifiOff size={12} />
          You're offline. You are seeing what was last loaded.
        </div>
      )}

      {/* The new-build banner that lived here was REMOVED (owner 2026-07-31:
          "why got 2 button refresh?") — NewVersionBanner.tsx already shows the
          bottom "A newer version is ready · Refresh now" toast, so this
          top-centre pill was a duplicate prompt for the same event. */}

      {showInstall && (
        <LazySlot resetKey="install-card" fallback={null}>
          <InstallCard onInstall={install} onClose={dismissInstall} />
        </LazySlot>
      )}
    </>
  );
}
