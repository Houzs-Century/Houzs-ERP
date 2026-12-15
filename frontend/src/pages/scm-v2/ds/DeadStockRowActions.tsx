import { useState } from 'react';
import { Button } from '@2990s/design-system';
import { ArrowRightLeft, Ban, Hash, MapPin, PackageCheck, Pencil, Printer, ShieldAlert, Tags, Truck, Undo2, type LucideIcon } from 'lucide-react';
import { RowActionsMenu, type MenuItem } from '../../../components/RowActionsMenu';
import { categoryHasVariantAxes } from '../../../vendor/scm/lib/ds-variant-rows';
import { conditionLabel, DS_CONDITIONS, type DeadPiece, type DsTag } from '../../../vendor/scm/lib/dead-stock-queries';
import { useDsPrint } from '../../../vendor/scm/lib/ds-print';
import {
  AllocateModal, ChangeRackModal, canChangeRack, canEditValue, useAllocateAction, useConditionAction, useEditValueAction, useReturnAction, useWriteOffAction,
} from './DsActions';

/** One row of the Dead & Extra Stock table: a piece with no DS number yet, or a DS piece. */
export type DeadRow = { kind: 'piece'; p: DeadPiece } | { kind: 'ds'; t: DsTag };

/** A transfer MRP suggests for an unnumbered piece, already worded for the button. */
export type RowTransfer = { label: string; title: string; run: () => void; busy: boolean };

const item = (icon: LucideIcon, label: string, onClick: () => void, danger = false): MenuItem => ({ icon, label, onClick, danger });

/** Fill variant applies only to sofa / bedframe stock keyed with no variant. */
export const canFillVariant = (p: DeadPiece): boolean => p.noVariant && !p.consignment && categoryHasVariantAxes(p.category);

/** The row's one primary inline button (if any) and its "..." menu with every other action (owner 2026-12-16). */
export function DeadStockRowActions({ row, wanted, transfer, onGiveDs, onFill }: {
  row: DeadRow;
  wanted: boolean;
  transfer: RowTransfer | null;
  onGiveDs: (p: DeadPiece) => void;
  onFill: (p: DeadPiece) => void;
}) {
  const [modal, setModal] = useState<'rack' | 'allocate' | null>(null);
  const dsPrint = useDsPrint();
  const edit = useEditValueAction();
  const alloc = useAllocateAction();
  const cond = useConditionAction();
  const writeOff = useWriteOffAction();
  const ret = useReturnAction();

  if (row.kind === 'piece') {
    const p = row.p;
    const items: MenuItem[] = [];
    if (!p.consignment) items.push(item(Hash, 'Change to DS number', () => onGiveDs(p)));
    if (canFillVariant(p)) items.push(item(Tags, 'Fill variant', () => onFill(p)));
    if (transfer) items.push(item(ArrowRightLeft, transfer.label, transfer.run));
    return (
      <span className="inline-flex items-center gap-1">
        {transfer && wanted && <Button variant="primary" size="sm" disabled={transfer.busy} title={transfer.title} onClick={transfer.run}>Transfer</Button>}
        {items.length > 0 && <RowActionsMenu items={items} title={`Actions for ${p.itemCode}`} />}
      </span>
    );
  }

  const t = row.t;
  const st = alloc.state(t);
  const openAllocate = () => void alloc.precheck(t).then((ok) => { if (ok) setModal('allocate'); });
  const items: MenuItem[] = [];
  if (t.status !== 'SHIPPED' && t.status !== 'VOID') items.push(item(Printer, t.printCount ? 'Reprint sticker' : 'Print sticker', () => void dsPrint.print([t])));
  if (canChangeRack(t)) items.push(item(MapPin, 'Change rack', () => setModal('rack')));
  if (st === 'allocate') items.push(item(PackageCheck, 'Allocate to SO', openAllocate));
  if (st === 'release') items.push(item(Undo2, `Release from ${t.soDocNo ?? 'order'}`, () => void alloc.releaseIt(t)));
  if (canEditValue(t)) {
    items.push(item(Pencil, 'Edit value', () => void edit.run(t)));
    for (const c of DS_CONDITIONS) if (c !== t.condition) items.push(item(ShieldAlert, `Condition: ${conditionLabel(c)}`, () => void cond.run(t, c)));
  }
  if (writeOff.state(t) === 'ok') items.push(item(Ban, 'Write off', () => void writeOff.run(t), true));
  if (t.status !== 'SHIPPED' && t.status !== 'VOID' && !ret.blocked(t)) items.push(item(Truck, 'Return to supplier', () => void ret.run(t), true));
  return (
    <span className="inline-flex items-center gap-1">
      {st === 'allocate' && wanted && <Button variant="primary" size="sm" onClick={openAllocate}>Allocate</Button>}
      {items.length > 0 && <RowActionsMenu items={items} title={`Actions for ${t.dsNo}`} />}
      {modal === 'rack' && <ChangeRackModal tag={t} onClose={() => setModal(null)} />}
      {modal === 'allocate' && <AllocateModal tag={t} onClose={() => setModal(null)} />}
    </span>
  );
}
