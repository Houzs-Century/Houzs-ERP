import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fmtDate, fmtDateTime, fmtSen } from '@2990s/shared';
import { useAuth } from '../../auth/AuthContext';
import { canOperateDeliveryOrders } from '../../auth/salesAccess';
import { PageHeader } from '../../components/Layout';
import { DoPodUpload } from '../../components/scm-v2/DoPodUpload';
import { ReportCaseForm } from '../../components/assr/ReportCaseForm';
import { markDocLinkOpen } from '../../lib/openDocInTab';
import {
  groupDeliveryProblems, groupUnpressed, nothingToDecide, problemChip, problemOutcome, unpressedCrew, UNPRESSED_HEADING, UNPRESSED_HINT, UNPRESSED_OPEN, unpressedTotalSen,
  useDeliveryProblemConfig, useDeliveryProblems, type DeliveryProblem, type NoPhotoDelivery, type UnpressedDelivery,
} from '../../vendor/scm/lib/delivery-problem-queries';
import { useProblemDecisions } from './use-problem-decisions';
import { useRowInView } from '../../lib/rowInView';
import { cn } from '../../lib/utils';
import { Chip, primaryBtn, secondaryBtn } from './fleet/ui';

type View = 'open' | 'done';

/** Operation's list of the drivers' Problem reports (owner 2026-12-08): each
    is decided here: count as delivered, open a service case, or reschedule. */
export const DriverProblems = () => {
  const [params, setParams] = useSearchParams();
  const view: View = params.get('view') === 'done' ? 'done' : 'open';
  const list = useDeliveryProblems(view);
  const data = list.data;
  const focusId = params.get('problem');
  useRowInView(focusId, !!data);
  const reasons = useDeliveryProblemConfig(true).data?.reasons ?? null;
  const [caseFor, setCaseFor] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Transportation" title="Delivery Problems"
        info="Deliveries a driver could not complete, complaints reported after delivery, and deliveries whose day passed with nobody pressing Delivered. A delivery with a Problem is not invoiced until it is decided here."
        actions={<Link to="/scm/delivery-to-invoice" className={cn(secondaryBtn, 'inline-flex items-center')}>Problem reasons</Link>} />
      <div role="tablist" aria-label="Delivery Problems" className="flex gap-1 border-b border-border">
        {(['open', 'done'] as const).map((v) => (
          <button key={v} type="button" role="tab" aria-selected={v === view}
            onClick={() => setParams((p) => { p.set('view', v); return p; }, { replace: true })}
            className={cn('-mb-px border-b-2 px-4 py-2.5 text-[13px] font-semibold', v === view ? 'border-primary text-primary' : 'border-transparent text-ink-muted hover:text-ink')}>
            {v === 'open' ? 'To decide' : 'Decided'}
          </button>
        ))}
      </div>
      {data && !data.flow.enabled && (
        <p className="rounded-lg bg-surface-2 px-3 py-2 text-[12.5px] text-ink-secondary">
          The delivery to invoice flow is off, so nothing here raises a sales invoice. Finance switches it on in Finance, Setup, <Link to="/scm/delivery-to-invoice" className="font-semibold text-accent underline">Delivery to Invoice</Link>.
        </p>
      )}
      {list.isError && <p className="text-[13px] text-[color:var(--hz-dk-err,#8a2c2c)]">The reports could not be loaded.</p>}
      {list.isLoading && <p className="text-[13px] text-ink-muted">Loading reports...</p>}
      {data && nothingToDecide(data) && (
        <p className="text-[13px] text-ink-muted">{view === 'open' ? 'Nothing to decide.' : 'No decided reports yet.'}</p>
      )}
      {data && groupDeliveryProblems(data.problems, reasons).map((g) => (
        <section key={g.key} data-testid="problem-group" className="space-y-2">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">{`${g.title} (${g.count})`}</h2>
            <p className="text-[12.5px] text-ink-muted">{g.hint}</p>
          </div>
          {g.byProblem.map((b) => (
            <div key={b.code} className="space-y-2">
              <h3 className="border-l-2 border-primary pl-2 text-[12.5px] font-semibold text-ink-secondary">{`${b.label} (${b.problems.length})`}</h3>
              {b.problems.map((p) => <ProblemRow key={p.id} p={p} focused={p.id === focusId} canSettle={data.canSettle} onOpenCase={() => setCaseFor(p.id)} />)}
            </div>
          ))}
        </section>
      ))}
      {data && data.unpressed.length > 0 && <UnpressedList rows={data.unpressed} />}
      {data && view === 'open' && data.noPhoto.length > 0 && <NoPhotoList rows={data.noPhoto} />}
      {caseFor && <ReportCaseForm issueId={caseFor} onClose={() => setCaseFor(null)} />}
    </div>
  );
};

function ProblemRow({ p, focused, canSettle, onOpenCase }: { p: DeliveryProblem; focused: boolean; canSettle: boolean; onOpenCase: () => void }) {
  const { can, busy, doLabel, countDelivered, reschedule } = useProblemDecisions(p, canSettle);
  const chip = problemChip(p);

  return (
    <div data-testid="driver-problem" data-request-id={p.id} className={cn('rounded-xl border px-4 py-3', focused ? 'border-primary bg-primary-soft' : 'border-border bg-surface')}>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        {p.doId ? <Link to={`/scm/delivery-orders/${p.doId}`} className="font-semibold text-primary">{doLabel}</Link> : <span className="font-semibold">{doLabel}</span>}
        <Chip tone={chip.tone}>{chip.text}</Chip>
        {p.soDocNo && <Link to={`/scm/sales-orders/${encodeURIComponent(p.soDocNo)}`} className="text-ink-secondary underline">{p.soDocNo}</Link>}
        {p.customer && <span className="text-ink-secondary">{p.customer}</span>}
      </div>
      <div className="mt-1 text-[13.5px] font-semibold text-ink">{p.labels.join(', ')}</div>
      {p.note && <div className="whitespace-pre-wrap text-[13px] text-ink">{p.note}</div>}
      <div className="mt-1 text-[12px] text-ink-muted">
        {fmtDateTime(p.reportedAt)}
        {p.reportedBy ? ` by ${p.reportedBy}` : ''}
        {p.photoCount ? ` · ${p.photoCount} photo${p.photoCount === 1 ? '' : 's'}` : ''}
        {p.caseId !== null && <> · <Link to={`/assr/${p.caseId}`} onClick={markDocLinkOpen} className="underline">Service case {p.caseNo ?? p.caseId}</Link>{p.caseStage ? ` (${p.caseStage})` : ''}</>}
      </div>
      <div className="mt-1 text-[12.5px] text-ink-secondary">
        {problemOutcome(p)}
        {p.resolvedAt ? ` · ${fmtDateTime(p.resolvedAt)}` : ''}
        {p.resolvedBy ? ` by ${p.resolvedBy}` : ''}
      </div>
      {(can.count || can.openCase || can.reschedule) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {can.count && <button type="button" className={primaryBtn} disabled={busy} onClick={() => { void countDelivered(); }}>{p.holdsInvoice ? 'Count as delivered' : 'Mark handled'}</button>}
          {can.openCase && <button type="button" className={secondaryBtn} disabled={busy} onClick={onOpenCase}>Open service case</button>}
          {can.reschedule && <button type="button" className={secondaryBtn} disabled={busy} onClick={() => { void reschedule(); }}>Reschedule</button>}
        </div>
      )}
      {!canSettle && p.state !== 'handled' && (
        <p className="mt-2 text-[12px] text-ink-muted">Deciding needs the Delivery problems permission for your position.</p>
      )}
    </div>
  );
}

function UnpressedList({ rows }: { rows: UnpressedDelivery[] }) {
  const { user, can, pageAccess } = useAuth();
  const mayPress = canOperateDeliveryOrders(user, can, pageAccess);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section data-testid="unpressed-list" className="space-y-2">
      <div>
        <h2 className="flex flex-wrap items-baseline justify-between gap-2 text-[14px] font-semibold text-ink">
          {`${UNPRESSED_HEADING} (${rows.length})`}<span className="tabular-nums">{fmtSen(unpressedTotalSen(rows))}</span>
        </h2>
        <p className="text-[12.5px] text-ink-muted">{UNPRESSED_HINT}</p>
      </div>
      {groupUnpressed(rows).map((g) => (
        <div key={g.carrier} className="space-y-2">
          <h3 className="flex flex-wrap items-baseline justify-between gap-2 border-l-2 border-primary pl-2 text-[12.5px] font-semibold text-ink-secondary">
            {`${g.carrier} (${g.rows.length})`}<span className="tabular-nums">{fmtSen(g.amountSen)}</span>
          </h3>
          {g.rows.map((d) => (
            <div key={d.doId} data-testid="unpressed-delivery" className="rounded-xl border border-border bg-surface px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13px]">
                    <Link to={`/scm/delivery-orders/${d.doId}`} className="font-semibold text-primary">{d.doNumber ?? 'Delivery order'}</Link>
                    {d.soDocNo && <Link to={`/scm/sales-orders/${encodeURIComponent(d.soDocNo)}`} className="text-ink-secondary underline">{d.soDocNo}</Link>}
                    {d.customer && <span className="text-ink-secondary">{d.customer}</span>}
                  </div>
                  <div className="text-[12px] text-ink-muted">{`Delivery day ${fmtDate(d.dueDay)} · ${unpressedCrew(d)}`}</div>
                </div>
                <span className="text-[13px] tabular-nums text-ink">{fmtSen(d.amountSen)}</span>
                {mayPress && (
                  <button type="button" className={secondaryBtn} onClick={() => setOpenId(openId === d.doId ? null : d.doId)}>
                    {openId === d.doId ? 'Close' : UNPRESSED_OPEN}
                  </button>
                )}
              </div>
              {openId === d.doId && <DoPodUpload h={{ id: d.doId, do_number: d.doNumber, status: d.status, delivered_at: null, pod_r2_key: null, pod_photo_keys: [] }} />}
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}

function NoPhotoList({ rows }: { rows: NoPhotoDelivery[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <section className="space-y-2">
      <h2 className="text-[14px] font-semibold text-ink">{`Delivered without a photo (${rows.length})`}</h2>
      <p className="text-[12.5px] text-ink-muted">These are marked delivered but have no photo, so their orders are not invoiced. Add a photo and the invoice follows.</p>
      {rows.map((d) => (
        <div key={d.doId} data-testid="no-photo-delivery" className="rounded-xl border border-border bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Link to={`/scm/delivery-orders/${d.doId}`} className="font-semibold text-primary">{d.doNumber ?? 'Delivery order'}</Link>
            {d.soDocNo && <span className="text-ink-secondary">{d.soDocNo}</span>}
            {d.customer && <span className="text-ink-secondary">{d.customer}</span>}
            {d.deliveredDay && <span className="text-ink-muted">delivered {fmtDate(d.deliveredDay)}</span>}
            <button type="button" className={cn(secondaryBtn, 'ml-auto')} onClick={() => setOpenId(openId === d.doId ? null : d.doId)}>
              {openId === d.doId ? 'Close' : 'Add photos'}
            </button>
          </div>
          {openId === d.doId && <DoPodUpload h={{ id: d.doId, do_number: d.doNumber, status: 'DELIVERED', delivered_at: d.deliveredDay, pod_r2_key: null, pod_photo_keys: [] }} />}
        </div>
      ))}
    </section>
  );
}

export default DriverProblems;
