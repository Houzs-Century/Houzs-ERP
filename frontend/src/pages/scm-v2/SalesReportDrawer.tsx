import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { buildVariantSummary, orderLineIdentity } from '@2990s/shared';
import { fmtDateOrDash, fmtSenPlain } from '../../../../shared/src/vendor/shared/format';
import { DrawerResizeHandle, useDrawerWidth } from '../../components/ResizableDetailDrawer';
import type { FairCostByCategory, FairDetailResponse } from '../../vendor/scm/lib/fair-report-queries';

/** Where the Sales report's side panel keeps its width: a personal preference (owner 2026-12-17). */
export const SALES_DRAWER_WIDTH_KEY = 'panel-sales-report-drawer.v1';
const WIDTH = { initial: 520, min: 400, max: 1100 };

/** The Sales report's side panel width, dragged at its left edge and remembered; a page beside it steps aside by it. */
export const useSalesDrawerWidth = () => useDrawerWidth(SALES_DRAWER_WIDTH_KEY, WIDTH);

const cell = (sen: number | null | undefined): string => (sen ? fmtSenPlain(sen) : '—');
const money = (sen: number | null | undefined): string => fmtSenPlain(sen ?? 0);
const pct = (p: number | null | undefined): string => (p == null ? '—' : `${p.toFixed(1)}%`);
const catRows = (c: FairCostByCategory): [string, number][] => [
  ['Mattress / Sofa', c.mattress_sofa_cost_sen],
  ['Bedframe', c.bedframe_cost_sen],
  ['Accessories', c.accessories_cost_sen],
  ['Others', c.others_cost_sen],
  ['Service', c.service_cost_sen],
];

const th = 'px-3 py-2 text-left text-[10.5px] font-semibold uppercase tracking-brand text-ink-muted whitespace-nowrap';
const thR = 'px-3 py-2 text-right text-[10.5px] font-semibold uppercase tracking-brand text-ink-muted whitespace-nowrap';
const td = 'px-3 py-2.5 text-[12.5px] text-ink whitespace-nowrap';
const tdItem = 'px-3 py-2.5 text-[12.5px] text-ink min-w-[132px] whitespace-normal break-words';
const tdR = 'px-3 py-2.5 text-right text-[12.5px] text-ink tabular-nums whitespace-nowrap';
const docNoCls = 'text-[12.5px] font-semibold';

/** One order as the Sales report shows it: its lines with selling and cost, its cost by category, its margin and
 *  its SO → DO → invoice chain (Sales report and, owner 2026-12-17, Finance's Order costs). `detail` is the page's
 *  own read of the order; `backdrop` dims the page behind it, without one the page stays usable beside it. */
export function SalesReportDrawer({ docNo, detail: q, backdrop, drawerWidth, onClose, onOpenOrder }: {
  docNo: string | null;
  detail: { data: FairDetailResponse | undefined; isLoading: boolean; isError: boolean };
  backdrop: boolean;
  drawerWidth: ReturnType<typeof useSalesDrawerWidth>;
  onClose: () => void;
  onOpenOrder: (so: string | null | undefined) => void;
}) {
  const d = docNo ? q.data : undefined;

  useEffect(() => {
    if (!docNo) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [docNo, onClose]);

  const merchantLine = (p: { merchant_provider: string | null; installment_months: number | null }): string => {
    const parts: string[] = [];
    if (p.merchant_provider) parts.push(p.merchant_provider);
    if (p.installment_months) parts.push(`${p.installment_months}-mo plan`);
    return parts.join(' · ') || '—';
  };

  return (
    <>
      <div
        className={`fixed inset-0 z-40 bg-ink/30 transition-opacity duration-200 ${backdrop ? '' : 'md:hidden'} ${docNo ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onClick={onClose}
        aria-hidden
      />
      <aside
        role="dialog"
        aria-label="Order quick view"
        style={{ '--hz-sales-drawer-w': `${drawerWidth.width}px` } as CSSProperties}
        className={`fixed right-0 top-0 z-50 flex h-full w-full max-w-[520px] flex-col border-l border-border bg-surface shadow-slab transition-transform duration-200 md:w-[var(--hz-sales-drawer-w)] md:max-w-none ${docNo ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <DrawerResizeHandle onPointerDown={drawerWidth.startDrag} />
        <div className="flex h-14 shrink-0 items-center gap-3 bg-sidebar px-4 text-sidebar-ink">
          <button onClick={onClose} className="text-sidebar-ink-muted hover:text-sidebar-ink" aria-label="Close"><X size={18} /></button>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold">{d?.so_no ?? docNo ?? ''}</div>
            <div className="text-[10.5px] text-sidebar-ink-muted">Sales Order · Confirmed</div>
          </div>
          {docNo && (
            <button type="button" className="text-[12px] font-semibold text-sidebar-ink hover:underline" onClick={() => onOpenOrder(docNo)}>
              Open the order
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {q.isLoading && <div className="text-[13px] text-ink-muted">Loading…</div>}
          {q.isError && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[13px] text-err">Could not load this order.</div>}
          {d && (
            <>
              <div className="flex items-center gap-2">
                {d.branding && <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-accent">{d.branding}</span>}
                <span className="text-[12px] text-ink-muted">
                  Ordered {fmtDateOrDash(d.so_date)}{d.venue ? ` · ${d.venue}` : ''}
                </span>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-border bg-surface-2 px-4 py-3.5">
                <Meta k="SO No" v={<span className={docNoCls}>{d.so_no}</span>} />
                <Meta k="Order Form" v={<span className={docNoCls}>{d.order_form ?? '—'}</span>} />
                <Meta k="Salesperson" v={d.salesperson ?? '—'} />
                <Meta k="Project / Fair" v={d.project ?? '—'} />
                <Meta k="State" v={d.state ?? '—'} />
                <Meta k="Payment" v={d.payment_methods.join(' + ') || '—'} />
              </dl>

              <SectionH>Document linkage · SO → DO → Invoice</SectionH>
              <div className="flex flex-wrap items-stretch gap-1.5">
                <ChainLink label="Sales Order" nos={[d.linkage.so_no]} sub={`Confirmed ${fmtDateOrDash(d.so_date)}`} done />
                <ChainArrow />
                <ChainLink label="Delivery Order" nos={d.linkage.do_nos} sub={d.linkage.do_nos.length ? 'Delivered' : 'Not yet delivered'} done={!!d.linkage.do_nos.length} />
                <ChainArrow />
                <ChainLink label="Invoice" nos={d.linkage.invoice_nos} sub={d.linkage.invoice_nos.length ? 'Invoiced' : 'Not invoiced'} done={!!d.linkage.invoice_nos.length} />
              </div>

              <SectionH>Order lines · selling &amp; cost</SectionH>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead><tr>
                    <th className={th}>Item</th><th className={thR}>Qty</th><th className={thR}>Unit sell</th><th className={thR}>Amount</th><th className={thR}>Unit cost</th><th className={thR}>Line cost</th>
                  </tr></thead>
                  <tbody>
                    {d.lines.map((l, i) => {
                      /* Item CODE + variant, exactly like every other order-line
                         surface (owner 2026-07-24, shared order-line rule):
                         orderLineIdentity leads with the code and keeps the
                         variant summary (supplier code folded in) as the
                         subtitle; the description is dropped. */
                      const { primary, secondary } = orderLineIdentity({
                        code: l.item_code,
                        description: l.description,
                        variant:
                          buildVariantSummary(l.item_group ?? '', l.variants ?? null) ||
                          (l.description2 ?? ''),
                      });
                      return (
                      <tr key={i} className={`border-t border-border/60 ${l.cancelled ? 'opacity-50 line-through' : ''}`}>
                        <td className={tdItem}>
                          <div className="font-medium">{primary || '—'}</div>
                          {secondary && <div className="text-ink-muted">{secondary}</div>}
                          {l.remark?.trim() && <div className="text-ink-secondary italic">{l.remark.trim()}</div>}
                        </td>
                        <td className={tdR}>{l.qty ?? '—'}</td>
                        <td className={tdR}>{cell(l.unit_price_sen)}</td>
                        <td className={tdR}>{cell(l.amount_sen)}</td>
                        <td className={`${tdR} text-ink-muted`}>{cell(l.unit_cost_sen)}</td>
                        <td className={`${tdR} text-ink-muted`}>{cell(l.line_cost_sen)}</td>
                      </tr>
                      );
                    })}
                    {d.lines.length === 0 && <tr><td className={`${td} text-ink-muted`} colSpan={6}>No lines.</td></tr>}
                  </tbody>
                </table>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <MiniStat k="Amount" v={money(d.amount_sen)} />
                <MiniStat k="Selling" v={money(d.selling_sen)} />
                <MiniStat k="Service Rev." v={money(d.service_rev_sen)} />
                <MiniStat k="Total Cost" v={money(d.total_so_cost_sen)} />
                <MiniStat k="Margin" v={pct(d.margin_pct)} tone={(d.margin_pct ?? 0) >= 0 ? 'good' : 'bad'} />
                <MiniStat k="Balance" v={money(d.balance_sen)} />
              </div>

              <SectionH>Cost by category</SectionH>
              <div className="overflow-hidden rounded-lg border border-border">
                {catRows(d.cost_by_category).map(([label, v]) => (
                  <div key={label} className="flex items-center justify-between border-b border-border/60 px-3 py-2 text-[12.5px] last:border-b-0">
                    <span className="text-ink-secondary">{label}</span><span className="tabular-nums">{cell(v)}</span>
                  </div>
                ))}
                <div className="flex items-center justify-between bg-surface-2 px-3 py-2 text-[12.5px] font-semibold">
                  <span>Total SO Cost</span><span className="tabular-nums">{money(d.total_so_cost_sen)}</span>
                </div>
              </div>

              <SectionH>Deposit by tender</SectionH>
              <div className="space-y-2">
                {d.payments.length === 0 && <div className="text-[12px] text-ink-muted">No payments recorded.</div>}
                {d.payments.map((p, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
                    <span className="min-w-[74px] text-[12.5px] font-semibold text-ink">{p.tender ?? '—'}</span>
                    <span className="flex-1 text-[11px] text-ink-muted">{merchantLine(p)}</span>
                    <span className="text-[12.5px] font-semibold tabular-nums">{cell(p.amount_sen)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function Meta({ k, v }: { k: string; v: ReactNode }) {
  return <div><dt className="text-[9.5px] font-semibold uppercase tracking-brand text-ink-muted">{k}</dt><dd className="mt-0.5 text-[13px] text-ink">{v}</dd></div>;
}
function SectionH({ children }: { children: ReactNode }) {
  return <div className="mb-2 mt-5 text-[10.5px] font-bold uppercase tracking-brand text-ink-muted">{children}</div>;
}
function MiniStat({ k, v, tone }: { k: string; v: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="rounded-lg border border-border bg-surface-2 px-2.5 py-2">
      <div className="text-[8.5px] font-semibold uppercase tracking-brand text-ink-muted">{k}</div>
      <div className={`mt-0.5 text-[13px] font-semibold tabular-nums ${tone === 'good' ? 'text-synced' : tone === 'bad' ? 'text-err' : 'text-ink'}`}>{v}</div>
    </div>
  );
}
/* `nos` is an ARRAY because a Sales Order routinely ships on more than one DO
   and invoices on more than one SI. Every number renders, one per line, and
   `sub` states the stage's status only (owner 2026-08-01: 需要应用到所有列表). */
function ChainLink({ label, nos, sub, done }: { label: string; nos: string[]; sub: string; done: boolean }) {
  return (
    <div className={`min-w-[118px] flex-1 rounded-lg border px-3 py-2.5 ${done ? 'border-primary/30 bg-primary/5' : 'border-dashed border-border bg-surface-2'}`}>
      <div className="text-[9.5px] font-bold uppercase tracking-brand text-ink-muted">{label}</div>
      <div className={`${docNoCls} mt-0.5 flex flex-col gap-0.5 ${done ? 'text-primary-ink' : 'text-ink-muted'}`}>
        {nos.length === 0 ? <span>—</span> : nos.map((n) => <span key={n}>{n}</span>)}
      </div>
      <div className="mt-0.5 text-[10.5px] text-ink-muted">{sub}</div>
    </div>
  );
}
function ChainArrow() {
  return <div className="flex items-center px-0.5 text-ink-muted">→</div>;
}
