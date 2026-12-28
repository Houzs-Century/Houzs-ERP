import type { ReactNode } from "react";
import { fmtQty } from "@2990s/shared";
import { cn } from "../lib/utils";
import { useStockTransferDetail, type StockTransferLine } from "../vendor/scm/lib/stock-queries";
import { variantKeyLabel } from "../vendor/scm/lib/variant-key-label";

const COLUMNS = "grid-cols-[minmax(140px,1.1fr)_minmax(180px,1.8fr)_minmax(180px,1.8fr)_64px_minmax(120px,1.2fr)_minmax(110px,0.8fr)]";

const Dash = () => <span className="text-ink-muted">—</span>;

function Message({ children, failed }: { children: ReactNode; failed: boolean }) {
  return (
    <div role={failed ? "alert" : undefined} className={cn("py-4 text-center text-[12px]", failed ? "text-err" : "text-ink-muted")}>
      {children}
    </div>
  );
}

function WideLines({ lines }: { lines: StockTransferLine[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <div className="min-w-[860px]">
        <div className={cn("grid items-start gap-4 border-b border-border-subtle bg-surface-2 px-4 py-2 font-mono text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted", COLUMNS)}>
          <span>SKU</span>
          <span>Description</span>
          <span>Variant</span>
          <span className="text-right">Qty</span>
          <span>Description 2</span>
          <span>Rack at destination</span>
        </div>
        {lines.map((l) => (
          <div key={l.id} className={cn("grid items-start gap-4 border-b border-border-subtle px-4 py-2.5 text-[12.5px] text-ink-secondary last:border-b-0", COLUMNS)}>
            <span className="min-w-0 break-words font-docno font-semibold text-ink">{l.item_code}</span>
            <span className="min-w-0 break-words text-ink">{l.product_name || <Dash />}</span>
            <span className="min-w-0 break-words">{variantKeyLabel(l.variant_key, "") || <Dash />}</span>
            <span className="text-right font-money font-semibold text-ink">{fmtQty(l.qty)}</span>
            <span className="min-w-0 break-words">{l.notes?.trim() || <Dash />}</span>
            <span className="min-w-0 break-words">{l.rack_label || <span className="text-ink-muted">No rack</span>}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function CompactLines({ lines }: { lines: StockTransferLine[] }) {
  return (
    <ul className="divide-y divide-border-subtle">
      {lines.map((l) => {
        const variant = variantKeyLabel(l.variant_key, "");
        return (
          <li key={l.id} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0 text-[11.5px] leading-snug text-ink-secondary">
              <div className="break-words text-[12.5px] font-semibold text-ink">{l.product_name || l.item_code}</div>
              {l.product_name && <div className="break-words font-docno text-[11px] text-ink-muted">{l.item_code}</div>}
              {variant && <div className="mt-0.5 break-words">{variant}</div>}
              {l.notes?.trim() && <div className="mt-0.5 break-words">{l.notes}</div>}
              <div className="mt-0.5 text-ink-muted">{l.rack_label ? `Rack ${l.rack_label}` : "No rack"}</div>
            </div>
            <span className="shrink-0 font-money text-[13px] font-bold text-ink">x{fmtQty(l.qty)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** What a stock transfer moves, read when its row or card is opened. No money: docs/modules/stock-transfer.md. */
export function StockTransferLinesExpansion({ id, layout }: { id: string; layout: "wide" | "compact" }) {
  const { data, isPending, error } = useStockTransferDetail(id);
  if (isPending) return <Message failed={false}>Loading items…</Message>;
  if (!data) {
    return <Message failed>{error instanceof Error && error.message ? error.message : "Could not load the items."}</Message>;
  }
  if (data.lines.length === 0) return <Message failed={false}>No items on this transfer.</Message>;
  return layout === "wide" ? <WideLines lines={data.lines} /> : <CompactLines lines={data.lines} />;
}
