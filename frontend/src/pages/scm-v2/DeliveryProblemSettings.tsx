import { useState } from 'react';
import { fmtDate } from '@2990s/shared';
import { PageHeader } from '../../components/Layout';
import { DateField } from '../../vendor/scm/components/DateField';
import { todayMyt } from '../../vendor/scm/lib/dates';
import {
  useDeliveryProblemConfig, useSaveDeliveryInvoiceFlow, useSaveProblemReasons,
  type DeliveryInvoiceFlowView, type DeliveryProblemConfig,
} from '../../vendor/scm/lib/delivery-problem-queries';
import { cn } from '../../lib/utils';
import { Card, Chip, Switch, inputCls, primaryBtn, secondaryBtn } from './fleet/ui';

/** Where the switch stands, in words. */
export function flowStateText(flow: DeliveryInvoiceFlowView, today: string): string {
  if (!flow.enabled || !flow.fromDate) return 'Off. Sales invoices are raised as before.';
  if (flow.fromDate > today) return `Starts on ${fmtDate(flow.fromDate)}.`;
  return `On since ${fmtDate(flow.fromDate)}.`;
}

/** The delivery to invoice switch and the driver's Problem list: its own page
    under Transportation (owner 2026-12-09: not in Problem reasons, under Transportation). */
export const DeliveryProblemSettings = () => {
  const config = useDeliveryProblemConfig(true);
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Finance · Setup" title="Delivery to Invoice"
        description="The switch that turns a delivered order into its sales invoice, and the reasons a driver ticks on pressing Problem." />
      {config.isError && <p className="text-[13px] text-[color:var(--hz-dk-err,#8a2c2c)]">The settings could not be loaded.</p>}
      {config.isLoading && <p className="text-[13px] text-ink-muted">Loading settings...</p>}
      {config.data && <FlowCard key={`${String(config.data.flow.enabled)}-${config.data.flow.fromDate ?? ''}`} config={config.data} />}
      {config.data && <ReasonsCard key={config.data.reasons.map((r) => `${r.code}:${r.label}:${String(r.active)}:${String(r.needsNote)}`).join('|')} config={config.data} />}
    </div>
  );
};

function FlowCard({ config }: { config: DeliveryProblemConfig }) {
  const save = useSaveDeliveryInvoiceFlow();
  const today = todayMyt();
  const flow = config.flow;
  const [enabled, setEnabled] = useState(flow.enabled);
  const [fromDate, setFromDate] = useState(flow.fromDate ?? '');
  const started = flow.enabled && flow.fromDate !== null && flow.fromDate <= today;
  const changed = enabled !== flow.enabled || (enabled && fromDate !== (flow.fromDate ?? ''));
  const problem = enabled && !fromDate ? 'Pick the day the flow starts.'
    : enabled && !started && fromDate < today ? 'The start day cannot be in the past.' : null;
  return (
    <Card title="Delivery to invoice" action={<Chip tone={flow.activeToday ? 'green' : 'grey'}>{flow.activeToday ? 'On' : flow.enabled ? 'Starting' : 'Off'}</Chip>}>
      <div className="space-y-3 text-[13px] text-ink">
        <p data-testid="flow-state">{flowStateText(flow, today)}</p>
        <ul className="list-disc space-y-1 pl-5 text-ink-secondary">
          <li>The driver presses Delivered with at least 1 photo: that is the sale. The order gets one sales invoice when its last priced line is delivered, dated that day. RM 0 gift lines do not hold it.</li>
          <li>The driver presses Problem: the delivery is not counted and the order is not invoiced until Operation decides on the Delivery Problems page: count as delivered, open a service case (the invoice follows when the case is completed), or reschedule.</li>
          <li>A delivery return of goods already invoiced gets its credit note 3 days after it is saved (the 10:00 daily run), at the invoice price, posted and knocked off that invoice. Within those 3 days the return can be corrected or cancelled freely; Finance may still raise the note by hand earlier.</li>
          <li>An invoice or a return credit note that someone cancels is not raised again by itself: Finance raises it when it is due. Goods taken back with Undo delivered and delivered again are invoiced as usual.</li>
          <li>Orders delivered before the start day are left as they are. Deposit invoices are not affected.</li>
        </ul>
        {config.canSwitch ? (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex items-center gap-2">
              <Switch on={enabled} label="Delivery to invoice on" disabled={save.isPending} onClick={() => setEnabled((v) => !v)} />
              <span>{enabled ? 'On' : 'Off'}</span>
            </div>
            {enabled && (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Start day</span>
                <DateField value={fromDate} onChange={setFromDate} min={started ? undefined : today} disabled={started || save.isPending} aria-label="Delivery to invoice starts on" />
              </label>
            )}
            <button type="button" className={primaryBtn} disabled={!changed || problem !== null || save.isPending}
              onClick={() => save.mutate({ enabled, fromDate: enabled ? fromDate : null })}>
              {save.isPending ? 'Saving...' : 'Save'}
            </button>
          </div>
        ) : (
          <p className="text-ink-muted">Only Finance can switch this.</p>
        )}
        {problem && changed && <p className="text-[12.5px] text-[color:var(--hz-dk-err,#8a2c2c)]">{problem}</p>}
        {started && enabled && <p className="text-[12px] text-ink-muted">The start day cannot be moved once reached. Switch it off first.</p>}
      </div>
    </Card>
  );
}

type Row = { key: string; code: string | null; label: string; needsNote: boolean; active: boolean };

/** What is wrong with an edited list; null when it can be saved. */
export function reasonListProblem(rows: ReadonlyArray<Pick<Row, 'label' | 'active'>>): string | null {
  if (rows.length === 0) return 'The list needs at least one reason.';
  const seen = new Set<string>();
  for (const [i, r] of rows.entries()) {
    const label = r.label.trim();
    if (!label) return `Reason ${i + 1} has no words.`;
    if (seen.has(label.toLowerCase())) return `"${label}" is in the list twice.`;
    seen.add(label.toLowerCase());
  }
  return rows.some((r) => r.active) ? null : 'Keep at least one reason switched on.';
}

function ReasonsCard({ config }: { config: DeliveryProblemConfig }) {
  const save = useSaveProblemReasons();
  const [rows, setRows] = useState<Row[]>(() => config.reasons.map((r) => ({ key: r.code, code: r.code, label: r.label, needsNote: r.needsNote, active: r.active })));
  const [nextKey, setNextKey] = useState(1);
  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (i: number, by: -1 | 1) => setRows((rs) => {
    const j = i + by;
    if (j < 0 || j >= rs.length) return rs;
    const next = [...rs];
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  });
  const problem = reasonListProblem(rows);
  const editable = config.canEditReasons;
  return (
    <Card title="Delivery problem reasons" action={config.customReasons ? null : <Chip tone="grey">Built-in list</Chip>}>
      <p className="mb-3 text-[12.5px] text-ink-muted">
        The choices a driver ticks on pressing Problem. A reason is never deleted, only switched off, so old reports keep their words. Renaming a reason renames it on old reports too.
      </p>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={r.key} data-testid="problem-reason-row" className={cn('flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2', !r.active && 'opacity-60')}>
            <input aria-label={`Reason ${i + 1}`} value={r.label} maxLength={80} disabled={!editable || save.isPending}
              onChange={(e) => set(r.key, { label: e.target.value })} className={cn(inputCls, 'min-w-[220px] flex-1')} />
            <label className="flex items-center gap-1.5 text-[12.5px] text-ink">
              <input type="checkbox" checked={r.needsNote} disabled={!editable || save.isPending} onChange={() => set(r.key, { needsNote: !r.needsNote })} />
              Needs a note
            </label>
            <Switch on={r.active} label={`${r.label || `Reason ${i + 1}`} switched on`} disabled={!editable || save.isPending} onClick={() => set(r.key, { active: !r.active })} />
            {editable && r.code === null && (
              <button type="button" className={secondaryBtn} aria-label={`Remove new reason ${i + 1}`} disabled={save.isPending}
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</button>
            )}
            {editable && (
              <span className="flex gap-1">
                <button type="button" className={secondaryBtn} aria-label={`Move reason ${i + 1} up`} disabled={i === 0 || save.isPending} onClick={() => move(i, -1)}>Up</button>
                <button type="button" className={secondaryBtn} aria-label={`Move reason ${i + 1} down`} disabled={i === rows.length - 1 || save.isPending} onClick={() => move(i, 1)}>Down</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {editable ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className={secondaryBtn} disabled={save.isPending || rows.length >= 40}
            onClick={() => { setRows((rs) => [...rs, { key: `new-${nextKey}`, code: null, label: '', needsNote: false, active: true }]); setNextKey((k) => k + 1); }}>
            Add reason
          </button>
          <button type="button" className={primaryBtn} disabled={problem !== null || save.isPending}
            onClick={() => save.mutate(rows.map((r) => ({ code: r.code, label: r.label.trim(), needsNote: r.needsNote, active: r.active })))}>
            {save.isPending ? 'Saving...' : 'Save list'}
          </button>
          {problem && <span className="text-[12.5px] text-[color:var(--hz-dk-err,#8a2c2c)]">{problem}</span>}
        </div>
      ) : (
        <p className="mt-3 text-[12.5px] text-ink-muted">Only Operation and Purchasing can change this list.</p>
      )}
    </Card>
  );
}

export default DeliveryProblemSettings;
