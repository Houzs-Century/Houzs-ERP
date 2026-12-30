import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "../../components/Button";
import { getActiveCompanyId } from "../../lib/activeCompany";

export const warehousesKey = () => ["courier-settings", "warehouses", getActiveCompanyId()];

export function Notice({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  return (
    <div role="alert" className="flex flex-wrap items-start gap-2 rounded-lg border border-err/40 bg-err-bg px-4 py-2.5 text-[12.5px] leading-relaxed text-ink-secondary">
      <AlertTriangle size={14} className="mt-1 shrink-0 text-err" />
      <div className="min-w-0 flex-1 basis-56"><strong className="font-semibold text-ink">{title}</strong> {children}</div>
      {action}
    </div>
  );
}

export const wordsOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Please try again.");

export function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <Notice title="Could not load." action={<Button variant="secondary" onClick={onRetry}>Try again</Button>}>{wordsOf(error)}</Notice>;
}
