import { Fragment } from "react";
import { Share2 } from "lucide-react";
import { cn } from "../../lib/utils";
import { useAuth } from "../../auth/AuthContext";
import { useOpenDocInTab } from "../../lib/openDocInTab";
import { fmtQty } from "@2990s/shared";
import type { StockPathRow } from "../../vendor/scm/lib/stock-path-view";

/** The lot source chain of the units on the map's DO(s): PO, GRN, adjustment and transfer steps, each a link the viewer may open. */
export function StockPathSection({ rows, onNavigate }: { rows: StockPathRow[]; onNavigate?: () => void }) {
  const { can, pageAccess } = useAuth();
  const openDoc = useOpenDocInTab();
  if (rows.length === 0) return null;
  const allowed = (page: string | null) => !!page && (can("scm.access") || pageAccess(page) !== "none");
  return (
    <div className="mt-3 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5" data-testid="stock-path">
      <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[9px] font-semibold uppercase tracking-brand text-ink-muted">
        <Share2 size={11} />
        Stock path - where the delivered units came from
      </div>
      <div className="flex flex-col gap-2">
        {rows.map((r) => (
          <div key={r.key} className="min-w-0">
            <div className="truncate text-[11px] text-ink-secondary">
              {r.itemCode} x {fmtQty(r.qty)}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {r.steps.map((s, i) => {
                const linked = !!s.route && allowed(s.page);
                return (
                  <Fragment key={`${s.type}-${s.label}-${i}`}>
                    {i > 0 && <span aria-hidden className="text-[11px] text-ink-muted">&rarr;</span>}
                    <button
                      type="button"
                      disabled={!linked}
                      title={s.title}
                      onClick={() => {
                        if (!linked || !s.route) return;
                        onNavigate?.();
                        openDoc(s.route);
                      }}
                      className={cn(
                        "rounded-lg border px-2 py-1 text-left",
                        s.type === "none" ? "border-dashed border-border-strong bg-surface" : "border-primary/30 bg-primary-soft",
                        linked ? "cursor-pointer hover:-translate-y-px hover:shadow-slab" : "cursor-default",
                      )}
                    >
                      <span className="block font-mono text-[8.5px] font-bold uppercase tracking-brand text-ink-muted">{s.title}</span>
                      <span className={cn("block font-mono text-[11.5px] font-bold", s.type === "none" ? "text-ink-muted" : "text-primary-ink")}>
                        {s.label}
                      </span>
                    </button>
                  </Fragment>
                );
              })}
              <span aria-hidden className="text-[11px] text-ink-muted">&rarr;</span>
              <span className="rounded-lg border border-accent/40 bg-accent-soft px-2 py-1">
                <span className="block font-mono text-[8.5px] font-bold uppercase tracking-brand text-ink-muted">DO</span>
                <span className="block font-mono text-[11.5px] font-bold text-accent-ink">{r.doLabel}</span>
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
