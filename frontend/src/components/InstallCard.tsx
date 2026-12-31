import { Download, X } from "lucide-react";
import { ABOVE_PHONE_MENU } from "./installCardPosition";
import { CompanyMark } from "./CompanyMark";
import { shortCompanyName } from "../lib/branding";
import { useBranding } from "../hooks/useBranding";

/** Offers to install the app. Loaded only when the browser says it can be installed. */
export function InstallCard({ onInstall, onClose }: { onInstall: () => void; onClose: () => void }) {
  const installBranding = useBranding();
  return (
    <div className={`fixed inset-x-3 bottom-3 z-[100] mx-auto max-w-md rounded-2xl border border-border bg-surface px-[18px] py-4 shadow-slab sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[340px] ${ABOVE_PHONE_MENU}`}>
      <div className="flex items-start gap-3">
        <div className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl bg-ink p-2">
          <CompanyMark
            variant="mark"
            imgClassName="h-full w-full object-contain brightness-0 invert"
            uploadedImgClassName="h-full w-full object-contain"
            textClassName="text-[13px] font-bold text-white"
          />
        </div>
        <div className="flex-1">
          <div className="text-[13.5px] font-bold text-ink">
            Install {shortCompanyName(installBranding.companyName)} · ERP
          </div>
          <div className="mt-0.5 text-[11.5px] leading-relaxed text-ink-secondary">
            Add it to your home screen — opens in one tap, runs like a native app, and works even on a weak connection.
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              onClick={onInstall}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-[11.5px] font-bold text-white hover:bg-primary-ink"
            >
              <Download size={14} strokeWidth={2} />
              Install
            </button>
            <button
              onClick={onClose}
              className="rounded-lg border border-border bg-surface px-3 py-2 text-[11.5px] font-semibold text-ink-secondary hover:text-ink"
            >
              Not now
            </button>
          </div>
        </div>
        <button
          onClick={onClose}
          aria-label="Dismiss"
          className="shrink-0 rounded p-1 text-ink-muted hover:bg-surface-dim hover:text-ink"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
