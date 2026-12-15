import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@2990s/design-system';
import { Modal } from '../../../vendor/scm/components/Modal';
import { usePrompt } from '../../../vendor/scm/components/PromptDialog';
import { useConfirm } from '../../../vendor/scm/components/ConfirmDialog';
import { LineRackSelect } from '../../../vendor/scm/components/LineRackSelect';
import {
  conditionLabel, dsPath, fmtSen, DS_CONDITIONS, useDsAllocate, useDsCandidates, useDsChangeRack, useDsCondition, useDsEditValue, useDsRelease,
  useDsReturnToSupplier, type DsCondition, type DsTag, type DeadWhy, type WhyDoc,
} from '../../../vendor/scm/lib/dead-stock-queries';
import { useStockAdjustment } from '../../../vendor/scm/lib/stock-queries';

type Size = 'sm' | 'md' | 'lg';

/** A DS number, always a link to its own page (owner 2026-12-15). */
export const DsLink = ({ dsNo }: { dsNo: string }) => (
  <Link to={dsPath(dsNo)} style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{dsNo}</Link>
);

/** Edit the value of one DS piece: new unit cost + reason, audited server-side. */
export function EditValueButton({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const prompt = usePrompt();
  const edit = useDsEditValue();
  if (tag.status === 'SHIPPED' || tag.status === 'VOID') return null;
  const run = async () => {
    const cost = await prompt({
      title: `Edit value of ${tag.dsNo}`,
      body: `Now ${fmtSen(tag.unitCostSen)}. Enter the new unit cost in RM.`,
      defaultValue: tag.unitCostSen == null ? '' : (tag.unitCostSen / 100).toFixed(2),
      validate: (v) => (/^\d+(\.\d{1,2})?$/.test(v.trim()) ? null : 'Enter an amount like 450 or 450.50.'),
      confirmLabel: 'Next',
    });
    if (cost == null) return;
    const reason = await prompt({
      title: 'Reason for the change',
      placeholder: 'For example: supplier invoice came in at a different price',
      validate: (v) => (v.trim() ? null : 'A reason is required.'),
      confirmLabel: 'Save value',
    });
    if (reason == null) return;
    edit.mutate({ dsNo: tag.dsNo, unitCostSen: Math.round(Number(cost.trim()) * 100), reason: reason.trim() });
  };
  return <Button variant="ghost" size={size} onClick={() => void run()} disabled={edit.isPending}>Edit value</Button>;
}

/** Move a DS piece to another real rack of the warehouse it is in. */
export function ChangeRackButton({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const [open, setOpen] = useState(false);
  const [rackId, setRackId] = useState<string | null>(tag.rackId);
  const move = useDsChangeRack();
  if (tag.onHand <= 0 || !tag.warehouseId) return null;
  return (
    <>
      <Button variant="ghost" size={size} onClick={() => { setRackId(tag.rackId); setOpen(true); }}>Change rack</Button>
      {open && (
        <Modal title={`Change rack of ${tag.dsNo}`} onClose={() => setOpen(false)} width="min(440px, 100%)">
          <p style={{ margin: 0, fontSize: 'var(--fs-13)' }}>In {tag.warehouseCode ?? 'its warehouse'}, now on {tag.rackLabel ?? 'no rack'}.</p>
          <LineRackSelect warehouseId={tag.warehouseId} value={rackId} onChange={setRackId} ariaLabel={`New rack for ${tag.dsNo}`} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)' }}>
            <Button variant="ghost" size="md" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" size="md" disabled={move.isPending || rackId === tag.rackId}
              onClick={() => move.mutate({ dsNo: tag.dsNo, rackId }, { onSuccess: () => setOpen(false) })}>
              Save rack
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Allocate a FREE DS piece to one order line, or release it (owner 2026-12-15: from the DS side only). */
export function AllocateButton({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const [open, setOpen] = useState(false);
  const confirm = useConfirm();
  const release = useDsRelease();
  const allocate = useDsAllocate();
  const cands = useDsCandidates(open ? tag.dsNo : null);
  if (tag.matchedBy === 'hand') {
    return (
      <Button variant="ghost" size={size} disabled={release.isPending} onClick={() => void (async () => {
        const ok = await confirm({ title: `Release ${tag.dsNo} from ${tag.soDocNo ?? 'its order'}?`, body: 'The piece goes back to FREE and MRP plans again.', confirmLabel: 'Release' });
        if (ok) release.mutate({ dsNo: tag.dsNo });
      })()}>Release</Button>
    );
  }
  if (tag.status !== 'FREE') return null;
  if (tag.condition === 'DAMAGED') return <Button variant="ghost" size={size} disabled title="A damaged piece is not given to orders. Change its condition first.">Allocate to SO</Button>;
  const openIt = async () => {
    if (tag.condition === 'MINOR_DEFECT' && !(await confirm({ title: `${tag.dsNo} has a minor defect`, body: 'Make sure the customer accepts the piece as it is before you allocate it.', confirmLabel: 'Continue' }))) return;
    setOpen(true);
  };
  return (
    <>
      <Button variant="ghost" size={size} onClick={() => void openIt()}>Allocate to SO</Button>
      {open && (
        <Modal title={`Allocate ${tag.dsNo} to a sales order`} onClose={() => setOpen(false)} width="min(760px, 100%)">
          <p style={{ margin: 0, fontSize: 'var(--fs-13)', color: 'var(--fg-muted)' }}>
            Order lines that want {tag.itemCode} in exactly this variant, have a Processing Date, are not on hold, and are not covered yet. Earliest delivery first.
          </p>
          {cands.isLoading ? <p>Loading...</p> : (cands.data ?? []).length === 0 ? <p>No order line needs this piece right now.</p> : (
            <table style={{ width: '100%', fontSize: 'var(--fs-13)' }}>
              <thead><tr><th align="left">Sales order</th><th align="left">Customer</th><th align="left">Delivery</th><th align="right">Qty</th><th align="left">Stock</th><th /></tr></thead>
              <tbody>
                {(cands.data ?? []).map((c) => (
                  <tr key={c.soItemId}>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{c.soDocNo}</td>
                    <td>{c.debtorName ?? '-'}</td>
                    <td>{c.deliveryDate ?? '-'}</td>
                    <td align="right">{c.qty}</td>
                    <td>{c.stockStatus ?? '-'}{c.readyQty ? ` (${c.readyQty} ready)` : ''}</td>
                    <td align="right">
                      <Button variant="primary" size="sm" disabled={allocate.isPending}
                        onClick={() => allocate.mutate({ dsNo: tag.dsNo, soItemId: c.soItemId }, { onSuccess: () => setOpen(false) })}>
                        Allocate
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Modal>
      )}
    </>
  );
}

const WHY_PATH: Record<string, (d: WhyDoc) => string | null> = {
  SO: (d) => `/scm/sales-orders/${encodeURIComponent(d.no)}`,
  PO: (d) => (d.id ? `/scm/purchase-orders/${encodeURIComponent(d.id)}` : null),
  SA: (d) => (d.id ? `/scm/stock-adjustments/${encodeURIComponent(d.id)}` : null),
  ST: (d) => (d.id ? `/scm/stock-transfers/${encodeURIComponent(d.id)}` : null),
  STK: (d) => (d.id ? `/scm/stock-takes/${encodeURIComponent(d.id)}` : null),
  DR: (d) => (d.id ? `/scm/delivery-returns/${encodeURIComponent(d.id)}` : null),
  GRN: () => null,
};

/** Why a piece is dead, with the documents that prove it as links. */
export function WhyCell({ why }: { why: readonly DeadWhy[] | undefined }) {
  if (!why || why.length === 0) return <span>-</span>;
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {why.map((w) => (
        <span key={w.cause}>
          {w.cause}
          {w.docs.map((d) => {
            const to = WHY_PATH[d.type](d);
            return <span key={`${d.type}-${d.no}`}> · {to ? <Link to={to}>{d.no}</Link> : d.no}</span>;
          })}
        </span>
      ))}
    </span>
  );
}

/** Set GOOD / MINOR_DEFECT / DAMAGED on a DS piece; audited server-side. */
export function ConditionSelect({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const set = useDsCondition();
  const prompt = usePrompt();
  if (tag.status === 'SHIPPED' || tag.status === 'VOID') return <span>{conditionLabel(tag.condition)}</span>;
  const change = async (next: DsCondition) => {
    if (next === tag.condition) return;
    const note = await prompt({ title: `${tag.dsNo}: ${conditionLabel(next)}`, placeholder: 'What is wrong with it, or what was fixed (optional)', confirmLabel: 'Save condition' });
    if (note == null) return;
    set.mutate({ dsNo: tag.dsNo, condition: next, note: note.trim() });
  };
  return (
    <select aria-label={`Condition of ${tag.dsNo}`} value={tag.condition} disabled={set.isPending}
      style={{ fontSize: size === 'lg' ? 'var(--fs-15)' : 'var(--fs-13)', padding: size === 'lg' ? '10px 8px' : '2px 4px' }}
      onChange={(e) => void change(e.target.value as DsCondition)}>
      {DS_CONDITIONS.map((c) => <option key={c} value={c}>{conditionLabel(c)}</option>)}
    </select>
  );
}

/** Write a DS piece off: one stock adjustment (-1) at the piece's lot cost. Refused while an order holds it. */
export function WriteOffButton({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const prompt = usePrompt();
  const navigate = useNavigate();
  const post = useStockAdjustment();
  if (tag.status === 'SHIPPED' || tag.status === 'VOID' || !tag.warehouseId) return null;
  if (tag.status === 'MATCHED') return <Button variant="ghost" size={size} disabled title={`Allocated to ${tag.soDocNo ?? 'an order'}. Release it first.`}>Write off</Button>;
  const run = async () => {
    const reason = await prompt({
      title: `Write off ${tag.dsNo}?`,
      body: `Posts a stock adjustment taking 1 piece out of ${tag.warehouseCode ?? 'stock'} at ${fmtSen(tag.unitCostSen)}. Give the reason.`,
      validate: (v) => (v.trim() ? null : 'A reason is required.'),
      confirmLabel: 'Write off',
    });
    if (reason == null || !tag.warehouseId) return;
    post.mutate({
      warehouseId: tag.warehouseId, notes: `Write off ${tag.dsNo}: ${reason.trim()}`,
      lines: [{ itemCode: tag.itemCode, productName: tag.productName ?? undefined, qty: -1, reasonCode: tag.condition === 'DAMAGED' ? 'DAMAGE' : 'WRITEOFF',
        batchNo: tag.dsNo, variantKey: tag.variantKey, rackId: tag.rackId, notes: reason.trim() }],
    }, { onSuccess: (r) => navigate(`/scm/stock-adjustments/${encodeURIComponent(r.id)}`) });
  };
  return <Button variant="ghost" size={size} disabled={post.isPending} onClick={() => void run()}>Write off</Button>;
}

/** Return a DS piece to its supplier through the purchase return flow. Disabled, with the reason, when no PO is traceable. */
export function ReturnToSupplierButton({ tag, size = 'sm' }: { tag: DsTag; size?: Size }) {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const ret = useDsReturnToSupplier();
  if (tag.status === 'SHIPPED' || tag.status === 'VOID') return null;
  if (tag.returnBlock || !tag.returnPo) return <Button variant="ghost" size={size} disabled title={tag.returnBlock ?? 'No purchase order to return against.'}>Return to supplier</Button>;
  const po = tag.returnPo;
  const run = async () => {
    const ok = await confirm({
      title: `Return ${tag.dsNo} to the supplier?`,
      body: `The DS number comes off the piece (it goes back to batch ${po.poNo}), then the purchase return for ${po.poNo} opens. Save the return there to send it back.`,
      confirmLabel: 'Continue',
    });
    if (ok) ret.mutate({ dsNo: tag.dsNo }, { onSuccess: (r) => navigate(`/scm/purchase-returns/new?poId=${encodeURIComponent(r.poId)}`) });
  };
  return <Button variant="ghost" size={size} disabled={ret.isPending} onClick={() => void run()}>Return to supplier</Button>;
}
