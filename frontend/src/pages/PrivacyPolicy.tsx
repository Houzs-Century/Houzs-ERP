import { ShieldCheck } from "lucide-react";
import { IconTile, PRIMARY_BUTTON } from "../components/PlainSheet";
import { PRIVACY_POLICY_URL } from "../lib/privacyPolicy";

/** The page at /privacy: it links to the policy the app stores point at and restates none of it. */
export function PrivacyPolicy() {
  return (
    <div className="min-h-dvh bg-surface text-ink sm:bg-bg sm:px-6 sm:py-12">
      <main className="mx-auto w-full max-w-[440px] px-6 pb-[calc(env(safe-area-inset-bottom)+40px)] pt-[calc(env(safe-area-inset-top)+40px)] text-[16px] leading-relaxed sm:rounded-[26px] sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-stone">
        <IconTile tone="primary"><ShieldCheck size={28} strokeWidth={1.7} /></IconTile>
        <h1 className="text-[26px] font-bold leading-tight">Privacy Policy</h1>
        <p className="mt-2 text-ink-secondary">Houzs ERP is the internal work application of Houzs Century Sdn. Bhd.</p>
        <p className="mt-6 text-center text-ink-secondary">
          <a href={PRIVACY_POLICY_URL} className={`mb-2 text-center leading-snug ${PRIMARY_BUTTON}`}>Read the Houzs ERP Privacy Policy</a>{" "}
          (English and Bahasa Malaysia).
        </p>
        <p className="mt-6 border-t border-border-subtle pt-5 text-ink-secondary">
          Questions or requests about your data:{" "}
          <a href="mailto:it@houzscentury.com" className="inline-block min-h-[44px] break-all py-2 font-semibold text-primary underline underline-offset-2 dark:text-primary-ink">
            it@houzscentury.com
          </a>
        </p>
      </main>
    </div>
  );
}
