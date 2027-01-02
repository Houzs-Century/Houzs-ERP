import { Link } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "../components/Layout";

/** Where IT reads the health of every system. */
export const HUB_HEALTH_URL = "https://support.houzscentury.com/health";

export function SystemHealthMoved() {
  return (
    <div className="space-y-5">
      <PageHeader eyebrow="IT" title="System Health has moved" />
      <div className="max-w-xl rounded-lg border border-border bg-surface px-5 py-5 shadow-stone">
        <p className="text-[14px] leading-relaxed text-ink">
          It is now in IT Support, together with the other systems. Sign in there with your IT Support account.
        </p>
        <a
          href={HUB_HEALTH_URL}
          target="_blank"
          rel="noreferrer"
          className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-md bg-accent px-4 text-[13px] font-semibold text-white hover:opacity-90"
        >
          Open IT Support <ExternalLink size={14} />
        </a>
        <p className="mt-4 text-[13px] leading-relaxed text-ink-secondary">
          Who changed what in the ERP is still here:{" "}
          <Link to="/change-history" className="font-semibold text-accent hover:underline">Change History</Link>
        </p>
      </div>
    </div>
  );
}
