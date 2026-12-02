import { Link, useInRouterContext } from "react-router-dom";
import { cn } from "../lib/utils";
import { chainText, displayChains, docHref, type ChainPart, type DisplayChain, type SourceChain } from "../lib/sourceChain";

const solid =
  "rounded border border-border-subtle bg-surface-2 px-1.5 py-0.5 font-docno text-[11px] font-semibold text-accent-ink";
const floating =
  "rounded border border-dashed border-border px-1.5 py-0.5 font-docno text-[11px] font-semibold text-ink-secondary";
const muted =
  "rounded border border-border-subtle bg-surface-dim px-1.5 py-0.5 font-docno text-[10.5px] font-semibold text-ink-secondary";

function PartChip({ part, allocated }: { part: ChainPart; allocated: boolean }) {
  const inRouter = useInRouterContext();
  const href = docHref(part);
  const cls = cn(part.role === "origin" ? (allocated ? floating : solid) : muted, href && "hover:border-accent hover:underline");
  const title = allocated && part.role === "origin"
    ? `${part.title} Allocated to this line, not shipped yet.`
    : part.title;
  if (href && inRouter) {
    return (
      <Link to={href} title={title} className={cls} onClick={(e) => e.stopPropagation()} data-chain-role={part.role}>
        {part.text}
      </Link>
    );
  }
  return <span title={title} className={cls} data-chain-role={part.role}>{part.text}</span>;
}

export function SourceChainRow({ chain, showQty }: { chain: DisplayChain; showQty: boolean }) {
  const via = chain.parts.filter((p) => p.role === "via");
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1" title={chainText(chain)} data-testid="source-chain">
      {chain.parts.filter((p) => p.role !== "via").map((p) => (
        <PartChip key={`${p.role}-${p.text}`} part={p} allocated={chain.allocated} />
      ))}
      {via.length > 0 && <span className="text-[10.5px] text-ink-muted">via</span>}
      {via.map((p) => <PartChip key={`via-${p.text}`} part={p} allocated={false} />)}
      {showQty && chain.qty > 0 && <span className="text-[10.5px] text-ink-muted">{`x${chain.qty}`}</span>}
    </span>
  );
}

/**
 * Where a line's goods came from, as document chips (owner 2026-12-02): origin
 * (PO / adjustment / stock take), its GRN, then "via" the transfers / returns.
 * `pos` = the PO chips the surface already decided, kept as the PO authority.
 * Phone twin: SourceChainRowMobile in mobile/source-chips.tsx.
 */
export function SourceChainChips({ pos, chains }: { pos: readonly string[]; chains: readonly SourceChain[] | null | undefined }) {
  const list = displayChains(pos, chains);
  if (list.length === 0) return null;
  return (
    <span className="flex min-w-0 flex-col items-start gap-1">
      {list.map((d) => <SourceChainRow key={d.key} chain={d} showQty={list.length > 1} />)}
    </span>
  );
}

export default SourceChainChips;
