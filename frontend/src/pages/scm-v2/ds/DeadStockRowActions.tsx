import { useState } from 'react';
import { Button } from '@2990s/design-system';
import { ArrowRightLeft, Ban, Hash, MapPin, PackageCheck, Pencil, Printer, ShieldAlert, Tags, Truck, Undo2, type LucideIcon } from 'lucide-react';
import { type MenuItem } from '../../../components/RowActionsMenu';
import { DsRowMenu } from './DsRowMenu';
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
/** Inline Allocate on a wanted free DS row: 2990 only. A Houzs DS piece binds by queue on its own (owner 2026-12-16). */
export const showsInlineAllocate = (state: string | null, wanted: boolean, t: Pick<DsTag, 'dsFirst'>): boolean => state === 'allocate' && wanted && !t.dsFirst;

export const canFillVariant = (p: DeadPiece): boolean => p.noVariant && !p.consignment && categoryHasVariantAxes(p.category);

/** The row's one inline button (if any) and its "..." menu with every other action (owner 2026-12-16). `setTags`: every DS piece of the row's sofa set, printed together. */
export function DeadStockRowActions({ row, wanted, transfer, onGiveDs, onFill, setTags }: {
  row: DeadRow;
  wanted: boolean;
  transfer: RowTransfer | null;
  onGiveDs: (p: DeadPiece) => void;
  onFill: (p: DeadPiece) => void;
  setTags: readonly DsTag[];
}) {
  const [modal, setModal] = useState<'rack' | 'allocate' | null>(null);
  const dsPrint = useDsPrint();
  const edit = useEditValueAction();
  const alloc = useAllocateAction();
  const cond = useConditionAction();
  const writeOff = useWriteOffAction();
  const ret = useReturnAction();
  const wrap = 'inline-flex w-full items-center justify-end gap-1';

  if (row.kind === 'piece') {
    const p = row.p;
    const items: MenuItem[] = [];
    if (!p.consignment) items.push(item(Hash, 'Give DS number', () => onGiveDs(p)));
    if (canFillVariant(p)) items.push(item(Tags, 'Fill variant', () => onFill(p)));
    if (transfer) items.push(item(ArrowRightLeft, transfer.label, transfer.run));
    return (
      <span className={wrap}>
        {transfer && wanted
          ? <Button variant="primary" size="sm" disabled={transfer.busy} title={transfer.title} onClick={transfer.run}>Transfer</Button>
          : !p.consignment && <Button variant="secondary" size="sm" onClick={() => onGiveDs(p)}>Give DS number</Button>}
        <DsRowMenu items={items.length ? items : [item(Hash, 'Consignment stock keeps its batch', () => undefined)]} title={`Actions for ${p.itemCode}`} />
      </span>
    );
  }

  const t = row.t;
  const live = t.status !== 'SHIPPED' && t.status !== 'VOID';
  const st = alloc.state(t);
  const openAllocate = () => void alloc.precheck(t).then((ok) => { if (ok) setModal('allocate'); });
  const printSet = () => void dsPrint.print(setTags.length ? setTags : [t]);
  const items: MenuItem[] = [];
  if (live) items.push(item(Printer, t.printCount ? 'Reprint sticker' : 'Print sticker', printSet));
  if (canChangeRack(t)) items.push(item(MapPin, 'Change rack', () => setModal('rack')));
  if (st === 'allocate') items.push(item(PackageCheck, 'Allocate to SO', openAllocate));
  if (st === 'release') items.push(item(Undo2, `Release from ${t.soDocNo ?? 'order'}`, () => void alloc.releaseIt(t)));
  if (canEditValue(t)) {
    items.push(item(Pencil, 'Edit value', () => void edit.run(t)));
    for (const c of DS_CONDITIONS) if (c !== t.condition) items.push(item(ShieldAlert, `Condition: ${conditionLabel(c)}`, () => void cond.run(t, c)));
  }
  if (writeOff.state(t) === 'ok') items.push(item(Ban, 'Write off', () => void writeOff.run(t), true));
  if (live && !ret.blocked(t)) items.push(item(Truck, 'Return to supplier', () => void ret.run(t), true));
  return (
    <span className={wrap}>
      {showsInlineAllocate(st, wanted, t)
        ? <Button variant="primary" size="sm" onClick={openAllocate}>Allocate</Button>
        : live && <Button variant="secondary" size="sm" disabled={dsPrint.busy} onClick={printSet}>Print sticker</Button>}
      <DsRowMenu items={items.length ? items : [item(Printer, 'Nothing to do on a shipped piece', () => undefined)]} title={`Actions for ${t.dsNo}`} />
      {modal === 'rack' && <ChangeRackModal tag={t} onClose={() => setModal(null)} />}
      {modal === 'allocate' && <AllocateModal tag={t} onClose={() => setModal(null)} />}
    </span>
  );
}
