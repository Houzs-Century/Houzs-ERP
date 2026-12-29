// ----------------------------------------------------------------------------
// ReportLayoutEditor — where the owner arranges a Finance report (2026-09-14,
// docs/bugs/0911: 我要能自己调动排版，然后能自己加大 categories … 做公用然后选要不要，
// 类似 chart of account). One tree per report, shared by every company: a
// category is renamed in place, added at the top of a block or under another,
// deleted (what it held moves up a level — an account is never lost), moved
// by drag or by the ↑ ↓ buttons, and ticked per company like the chart of
// accounts. Accounts are the leaves; the block's accounts the tree does not
// place (the report prints them under Unassigned) are their own table under
// the tree (owner 2026-11-25) until placed, dragged in or picked up.
// Nothing reaches the server until Save; Reset puts the chart's own tree back.
// The blocks and their order are the report's own. On the P&L a line, a group or
// all a block holds may stand in another one (owner 2026-12-29: 「PNL 大组拖着大组分类
// 可以做了」); on the other reports the chart's section decides the block.
// The Cash Flow (owner 2026-09-18) adds a Direction column: a top category is
// In or Out, a line is In / Out / Net so one account may sit on both sides, a
// category names its own subtotal line, a subtotal row sums everything above
// it, and the spares are offered per side. Its Settlement / Deposit column
// (owner 2026-11-09) says where a group's money prints on the Settlement /
// Deposit view: Settlement, Deposit, split in parts (1 : 2 = a third and two
// thirds), or as the group above — and an account line may have its own
// (owner 2026-11-25: 我希望每个都可以自由调), else it follows its group; "As
// above" names what it follows.
//
// The owner's redesign (batch 6 §5.12, Finance-1a-Reports template 174–195):
// the editor stands IN PLACE of the report while it is open (InPlaceOfReport —
// the report and its header buttons step aside), its head carries Fold all ·
// Unfold all · Reset to chart · Save · Close with an "Unsaved changes" tag, a
// category is renamed in place with its subtotal line beside it, and Close
// asks before it drops unsaved changes, as leaving the page does. Rows dragged
// on the report and not saved yet come along as unsaved changes of the layout.
// ----------------------------------------------------------------------------

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, ChevronRight, GripVertical, Hand, Layers, PenLine, Plus, X } from 'lucide-react';
import { useSaveOnLeave } from '../../hooks/useLeaveGuard';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import {
  REPORT_TITLES, SPLIT_MAX_PART, addCategory, addSubtotal, categoryIds, crossesBlocks, itemKey, moveWithinSiblings, newCategoryId, newSubtotalId, removeCategory, removeSubtotal,
  renameCategory, setAccountFlow, setAccountSplit, setCategoryFlow, setCategorySplit, setCategoryTick, setTotalLabel, splitChoice, splitOfChoice, splitPart, splitWord, unplaceAccount,
  unplacedAccounts, useReportLayout, useResetReportLayout, useSaveReportLayout, withMove,
  type CashSplit, type DropTarget, type Flow, type Layout, type LayoutAccountRow, type LayoutBlockDef, type LayoutCategory, type LayoutCompany, type LayoutItem, type LayoutMove, type ReportKey,
  type Side, type SplitChoice,
} from '../../vendor/scm/lib/report-layout';
import { isRebateKey } from '../../vendor/shared/forecast-rebates';
import { scrollWhileDragging } from './dragScroll';
import { REPORT_PLACE, dropHeldMoves, heldMovesOf } from './reports/heldMoves';
import { InPlaceOfReport } from './reports/reportParts';
import tokens from './finance/finance-ui.module.css';
import s from './ReportLayoutEditor.module.css';

const ICON = { size: 14, strokeWidth: 1.75 } as const;
const sideWord = (side: Side): string => (side === 'in' ? 'In' : 'Out');

type Drag = { block: string; item: LayoutMove['item']; key: string };
type Rename = { id: string; label: string; total: string | null };

type Props = { report: ReportKey; onClose: () => void };

export const ReportLayoutEditor = ({ report, onClose }: Props) => {
  const q = useReportLayout(report);
  const save = useSaveReportLayout(report);
  const reset = useResetReportLayout(report);
  const askConfirm = useConfirm();

  const [brought] = useState(() => heldMovesOf(report));
  useEffect(() => dropHeldMoves(report), [report]);
  const [draft, setDraft] = useState<Layout | null>(null);
  const [dirty, setDirty] = useState(brought.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [rename, setRename] = useState<Rename | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /* Owner 2026-11-05: a long tree cannot be dragged past the screen. A row is picked
     up (parked), the page scrolled freely, and the row put down with Place here. */
  const [parked, setParked] = useState<Drag | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const [typingParts, setTypingParts] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!parked) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setParked(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [parked]);

  useEffect(() => {
    if (!drag) return;
    const onOver = (e: DragEvent) => scrollWhileDragging(e, scrollRef.current);
    document.addEventListener('dragover', onOver);
    return () => document.removeEventListener('dragover', onOver);
  }, [drag]);

  const data = q.data;
  useEffect(() => {
    if (!data) return;
    if (!dirty) setDraft(data.layout);
    else setDraft((now) => now ?? brought.reduce((layout, move) => withMove(layout, move) ?? layout, data.layout));
  }, [data, dirty, brought]);

  const names = useMemo(() => new Map((data?.accounts ?? []).map((a) => [a.code, a])), [data]);
  const companies: LayoutCompany[] = data?.companies ?? [];
  const cashFlow = report === 'rp';
  const span = 4 + companies.length + (cashFlow ? 2 : 0);
  const title = `Layout · ${REPORT_TITLES[report]}`;

  const apply = (next: Layout) => {
    if (!draft || next === draft) return;
    setDraft(next);
    setDirty(true);
    setError(null);
    setAsking(false);
  };

  const startRename = (id: string, label: string, total: string | null) => setRename({ id, label, total });
  const commitRename = () => {
    if (!draft || !rename) return;
    let next = draft;
    const label = rename.label.trim();
    if (label) next = renameCategory(next, rename.id, label);
    if (rename.total !== null) next = setTotalLabel(next, rename.id, rename.total);
    apply(next);
    setRename(null);
  };
  const renameKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') commitRename();
    if (e.key === 'Escape') setRename(null);
  };

  const takes = (from: Drag, block: string): boolean => from.block === block || crossesBlocks(report);
  const place = (block: string, item: LayoutMove['item'], target: DropTarget) => { if (draft) apply(withMove(draft, { block, item, to: target }) ?? draft); };
  const drop = (target: DropTarget, block: string) => {
    if (!drag || !takes(drag, block)) return;
    place(block, drag.item, target);
    setDrag(null);
    setOver(null);
  };
  const dragProps = (block: string, target: DropTarget, key: string) => {
    const onOver = (e: React.DragEvent) => {
      if (!drag || !takes(drag, block)) return;
      e.preventDefault();
      if (over !== key) setOver(key);
    };
    return {
      onDragEnter: onOver,
      onDragOver: onOver,
      onDragLeave: () => { if (over === key) setOver(null); },
      onDrop: (e: React.DragEvent) => { e.preventDefault(); drop(target, block); },
    };
  };
  const startDrag = (block: string, item: LayoutMove['item'], key: string) => ({
    draggable: true,
    onDragStart: () => setDrag({ block, item, key }),
    onDragEnd: () => { setDrag(null); setOver(null); },
  });
  const rowClass = (base: string, key: string): string =>
    [base, drag?.key === key || parked?.key === key ? s.dragging : '', over === key && drag?.key !== key ? s.dropOn : ''].filter(Boolean).join(' ');
  const pickUp = (block: string, item: LayoutMove['item'], key: string, label: string) => (
    <button type="button" className={s.iconBtn} aria-label={`Pick up ${label}`} title="Pick up: scroll to where it goes, then Place here"
      aria-pressed={parked?.key === key} onClick={() => setParked(parked?.key === key ? null : { block, item, key })}><Hand {...ICON} /></button>
  );
  const placeHere = (block: string, target: DropTarget, key: string, label: string) =>
    parked && takes(parked, block) && parked.key !== key && (
      <button type="button" className={s.place} aria-label={`${target.kind === 'into' ? 'Place inside' : 'Place before'} ${label}`}
        onClick={() => { place(block, parked.item, target); setParked(null); }}>
        {target.kind === 'into' ? 'Place inside' : 'Place here'}
      </button>
    );

  const onSave = async (): Promise<boolean> => {
    if (!draft) return false;
    setError(null);
    try {
      await save.mutateAsync(draft);
      setDirty(false);
      setAsking(false);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The layout was not saved.');
      return false;
    }
  };
  useSaveOnLeave(dirty, REPORT_PLACE, { save: onSave, discard: () => setDirty(false) });
  const onReset = async () => {
    const ok = await askConfirm({
      title: 'Reset the layout to the chart?',
      body: 'The saved layout is removed and the report follows the Chart of accounts again, for every company. Categories you added are lost; the accounts are not.',
      confirmLabel: 'Reset',
    });
    if (!ok) return;
    setError(null);
    try {
      await reset.mutateAsync();
      setDirty(false);
      setAsking(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The layout was not reset.');
    }
  };
  const close = () => { if (dirty) setAsking(true); else onClose(); };

  const toggleFold = (id: string) => setFolded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const foldAll = () => { if (draft) setFolded(new Set(categoryIds(draft))); };
  const unfoldAll = () => setFolded(new Set());

  const nameOf = (code: string): string => names.get(code)?.name ?? (isRebateKey(code) ? '(not estimated here)' : '(not on the chart)');
  const numberOf = (code: string): string => (isRebateKey(code) ? 'Estimate' : code);
  const calledOf = (code: string): string => (isRebateKey(code) ? nameOf(code) : code);
  const homeOf = (code: string): LayoutBlockDef | undefined => {
    const section = names.get(code)?.section;
    return section ? data?.blocks.find((b) => b.sections.includes(section)) : undefined;
  };
  const indentOf = (depth: number): React.CSSProperties => ({ paddingLeft: 16 * (depth - 1) });

  const order = (block: string, key: string, label: string) => (
    <span className={s.icons}>
      <button type="button" className={s.iconBtn} aria-label={`Move ${label} up`} title="Move up"
        onClick={() => draft && apply(moveWithinSiblings(draft, block, key, -1))}><ArrowUp {...ICON} /></button>
      <button type="button" className={s.iconBtn} aria-label={`Move ${label} down`} title="Move down"
        onClick={() => draft && apply(moveWithinSiblings(draft, block, key, 1))}><ArrowDown {...ICON} /></button>
    </span>
  );
  const noTicks = companies.map((co) => <td key={co.id} />);

  const renameBox = (it: { id: string; label: string }) => rename && (
    <span className={s.rename} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commitRename(); }}>
      <input
        autoFocus
        className={s.renName}
        aria-label={`Rename ${it.label}`}
        placeholder="Category name"
        value={rename.label}
        onChange={(e) => setRename({ ...rename, label: e.target.value })}
        onKeyDown={renameKeys}
      />
      {rename.total !== null && (
        <input
          className={s.renTotal}
          aria-label={`Subtotal name of ${it.label}`}
          title="Its subtotal line"
          placeholder={`Total ${rename.label.trim() || it.label}`}
          value={rename.total}
          onChange={(e) => setRename({ ...rename, total: e.target.value })}
          onKeyDown={renameKeys}
        />
      )}
      <button type="button" className={s.done} onClick={commitRename}>Done</button>
    </span>
  );

  /* A Settlement / Deposit choice — a group's (owner 2026-11-09) or an account line's own
     (2026-11-25): not split (a top group) or as the group above — named, so a line shows
     what it follows — all Settlement, all Deposit, or split in parts typed as whole numbers. */
  const splitControl = (
    key: string, label: string, split: CashSplit | undefined, follow: string,
    set: (layout: Layout, next: CashSplit | null) => Layout,
  ) => {
    const choice: SplitChoice = typingParts.has(key) && split ? 'parts' : splitChoice(split);
    const choose = (next: SplitChoice) => {
      if (!draft) return;
      setTypingParts((prev) => {
        const out = new Set(prev);
        if (next === 'parts') out.add(key); else out.delete(key);
        return out;
      });
      apply(set(draft, splitOfChoice(next)));
    };
    const setPart = (part: 'settlement' | 'deposit', typed: string) => {
      if (!draft || !split) return;
      apply(set(draft, { ...split, [part]: splitPart(typed, split[part]) }));
    };
    return (
      <span className={s.split}>
        <select aria-label={`Settlement / Deposit of ${label}`} className={s.select} value={choice}
          title="Where its money prints on the Settlement / Deposit view" onChange={(e) => choose(e.target.value as SplitChoice)}>
          <option value="">{follow}</option>
          <option value="settlement">Settlement</option>
          <option value="deposit">Deposit</option>
          <option value="parts">Split in parts</option>
        </select>
        {choice === 'parts' && split && (
          <span className={s.parts}>
            <input type="number" inputMode="numeric" min={0} max={SPLIT_MAX_PART} step={1} className={s.part}
              aria-label={`Settlement parts of ${label}`} title="Settlement parts" value={split.settlement}
              onChange={(e) => setPart('settlement', e.target.value)} />
            <span aria-hidden>:</span>
            <input type="number" inputMode="numeric" min={0} max={SPLIT_MAX_PART} step={1} className={s.part}
              aria-label={`Deposit parts of ${label}`} title="Deposit parts" value={split.deposit}
              onChange={(e) => setPart('deposit', e.target.value)} />
          </span>
        )}
      </span>
    );
  };
  const asAbove = (above: CashSplit | undefined): string => `As above (${splitWord(above)})`;

  const away = (code: string, block: string): React.ReactNode => {
    const home = homeOf(code);
    return home && home.key !== block && <>{' '}<span className={s.subText}>{`of ${home.title}`}</span></>;
  };
  const renderItems = (block: string, items: LayoutItem[], depth: number, above: CashSplit | undefined): React.ReactNode => items.map((it) => {
    const key = itemKey(it);
    if (it.kind === 'account') {
      return (
        <tr key={key} data-kind="account" className={rowClass('', key)} {...startDrag(block, it, key)} {...dragProps(block, { kind: 'before', key }, key)}>
          <td className={s.shrink}>
            <span className={s.codeCell} style={indentOf(depth)}>
              <span className={s.chevGap} aria-hidden />
              <span className={s.grip} title="Drag to move" aria-hidden><GripVertical {...ICON} /></span>
              <span className={s.code}>{numberOf(it.code)}</span>
            </span>
          </td>
          <td>{nameOf(it.code)}{away(it.code, block)}</td>
          {cashFlow && (
            <td>
              <select aria-label={`Direction of ${it.code}`} className={s.select} value={it.flow ?? 'in'}
                onChange={(e) => draft && apply(setAccountFlow(draft, block, key, e.target.value as Flow))}>
                <option value="in">In</option>
                <option value="out">Out</option>
                <option value="net">Net</option>
              </select>
            </td>
          )}
          {cashFlow && <td>{splitControl(key, it.code, it.split, asAbove(above), (l, next) => setAccountSplit(l, block, key, next))}</td>}
          {noTicks}
          <td className={`${s.shrink} ${s.center}`}>{order(block, key, calledOf(it.code))}</td>
          <td className={`${s.shrink} ${s.right}`}>
            <span className={s.icons}>
              {placeHere(block, { kind: 'before', key }, key, calledOf(it.code))}
              {pickUp(block, it, key, calledOf(it.code))}
              <button type="button" className={s.iconBtn} aria-label={`Unplace ${calledOf(it.code)}`} title="Back to Unassigned"
                onClick={() => draft && apply(unplaceAccount(draft, it.code, it.flow))}><X {...ICON} /></button>
            </span>
          </td>
        </tr>
      );
    }
    if (it.kind === 'subtotal') {
      return (
        <tr key={key} data-kind="subtotal" className={rowClass(s.subtotal, key)} {...startDrag(block, it, key)} {...dragProps(block, { kind: 'before', key }, key)}>
          <td className={s.shrink}>
            <span className={s.codeCell} style={indentOf(depth)}>
              <span className={s.chevGap} aria-hidden />
              <span className={s.grip} title="Drag to move" aria-hidden><GripVertical {...ICON} /></span>
            </span>
          </td>
          <td>
            {rename?.id === it.id ? renameBox(it) : (
              <span className={s.name}><span>{it.label}</span><span className={s.subText}>subtotal of everything above</span></span>
            )}
          </td>
          {cashFlow && <><td /><td /></>}
          {noTicks}
          <td className={`${s.shrink} ${s.center}`}>{order(block, key, it.label)}</td>
          <td className={`${s.shrink} ${s.right}`}>
            <span className={s.icons}>
              {placeHere(block, { kind: 'before', key }, key, it.label)}
              {pickUp(block, it, key, it.label)}
              {rename?.id !== it.id && (
                <button type="button" className={s.iconBtn} aria-label={`Rename ${it.label}`} title="Rename" onClick={() => startRename(it.id, it.label, null)}><PenLine {...ICON} /></button>
              )}
              <button type="button" className={`${s.iconBtn} ${s.iconBtnDanger}`} aria-label={`Delete ${it.label}`} title="Delete the subtotal line"
                onClick={() => draft && apply(removeSubtotal(draft, it.id))}><X {...ICON} /></button>
            </span>
          </td>
        </tr>
      );
    }
    const open = !folded.has(it.id);
    const side = cashFlow && depth === 1;
    return (
      <Fragment key={key}>
        <tr data-kind="category" className={rowClass(s.category, key)} {...startDrag(block, it, key)} {...dragProps(block, { kind: 'into', categoryId: it.id }, key)}>
          <td className={s.shrink}>
            <span className={s.codeCell} style={indentOf(depth)}>
              <button type="button" className={s.chev} aria-label={open ? `Fold ${it.label}` : `Unfold ${it.label}`} onClick={() => toggleFold(it.id)}>
                {open ? <ChevronDown {...ICON} /> : <ChevronRight {...ICON} />}
              </button>
              <span className={s.grip} title="Drag to move" aria-hidden><GripVertical {...ICON} /></span>
              <span className={s.code}>{it.code ?? ''}</span>
            </span>
          </td>
          <td>
            {rename?.id === it.id ? renameBox(it) : (
              <span className={s.name}>
                <span>{it.label}</span>
                {(side || it.totalLabel) && <span className={s.subText}>{`Subtotal line: ${it.totalLabel || `Total ${it.label}`}`}</span>}
              </span>
            )}
          </td>
          {cashFlow && (
            <td>
              {side && (
                <select aria-label={`Side of ${it.label}`} className={s.select} value={it.flow ?? 'in'}
                  onChange={(e) => draft && apply(setCategoryFlow(draft, it.id, e.target.value as Side))}>
                  <option value="in">In</option>
                  <option value="out">Out</option>
                </select>
              )}
            </td>
          )}
          {cashFlow && <td>{splitControl(it.id, it.label, it.split, depth === 1 ? 'Not split' : asAbove(above), (l, next) => setCategorySplit(l, it.id, next))}</td>}
          {companies.map((co) => (
            <td key={co.id} className={s.center}>
              <input
                type="checkbox"
                className={s.tick}
                aria-label={`${it.label} for ${co.code}`}
                title={`${co.code} shows ${it.label}; unticked, its accounts print under Unassigned there`}
                checked={!(it.hiddenFor ?? []).includes(co.id)}
                onChange={(e) => draft && apply(setCategoryTick(draft, it.id, co.id, e.target.checked))}
              />
            </td>
          ))}
          <td className={`${s.shrink} ${s.center}`}>{order(block, key, it.label)}</td>
          <td className={`${s.shrink} ${s.right}`}>
            <span className={s.icons}>
              {placeHere(block, { kind: 'before', key }, `${key}:before`, it.label)}
              {placeHere(block, { kind: 'into', categoryId: it.id }, key, it.label)}
              {pickUp(block, it, key, it.label)}
              {rename?.id !== it.id && (
                <button type="button" className={s.iconBtn} aria-label={`Rename ${it.label}`} title="Rename"
                  onClick={() => startRename(it.id, it.label, it.totalLabel ?? '')}><PenLine {...ICON} /></button>
              )}
              <button type="button" className={s.iconBtn} aria-label={`Add a category under ${it.label}`} title="Add a category under it"
                onClick={() => draft && apply(addCategory(draft, block, it.id, 'New category', newCategoryId()))}><Plus {...ICON} /></button>
              <button type="button" className={`${s.iconBtn} ${s.iconBtnDanger}`} aria-label={`Delete ${it.label}`} title="Delete · what it holds moves up a level"
                onClick={() => draft && apply(removeCategory(draft, it.id))}><X {...ICON} /></button>
            </span>
          </td>
        </tr>
        {open && renderItems(block, it.children, depth + 1, it.split ?? above)}
      </Fragment>
    );
  });

  const sparesOf = (block: LayoutBlockDef): Array<{ side: Side | null; rows: LayoutAccountRow[] }> => {
    if (!draft || !data) return [];
    return cashFlow
      ? [{ side: 'in', rows: unplacedAccounts(report, draft, block, data.accounts, 'in') }, { side: 'out', rows: unplacedAccounts(report, draft, block, data.accounts, 'out') }]
      : [{ side: null, rows: unplacedAccounts(report, draft, block, data.accounts) }];
  };
  const sideCategory = (block: string, side: Side): LayoutCategory | null =>
    (draft?.blocks[block] ?? []).find((it): it is LayoutCategory => it.kind === 'category' && (it.flow ?? 'in') === side) ?? null;
  const placeSpare = (block: string, code: string, side: Side | null) => {
    if (side === null) { place(block, { kind: 'account', code }, { kind: 'end' }); return; }
    const into = sideCategory(block, side);
    if (into) place(block, { kind: 'account', code, flow: side }, { kind: 'into', categoryId: into.id });
  };

  const renderBlock = (block: LayoutBlockDef) => {
    if (!draft || !data) return null;
    const items = draft.blocks[block.key] ?? [];
    const spares = sparesOf(block).flatMap((sp) => sp.rows.map((a) => a.code));
    const spareCount = spares.length;
    const blockKey = `title:${block.key}`;
    const whole = crossesBlocks(report) && items.length + spareCount > 0 ? { kind: 'block', key: block.key, label: block.title, loose: spares } as const : null;
    return (
      <Fragment key={block.key}>
        <tr data-block={block.key} className={rowClass(s.block, blockKey)} {...(whole && startDrag(block.key, whole, blockKey))} {...dragProps(block.key, { kind: 'end' }, blockKey)}>
          <td colSpan={2}>
            <span className={s.name}>
              {whole && <span className={s.grip} title="Drag all of it into another block" aria-hidden><GripVertical {...ICON} /></span>}
              <span>{block.title}</span>
              <span className={s.blockTools}>
                <button type="button" className={s.addLink} aria-label={`Add a category to ${block.title}`}
                  onClick={() => apply(addCategory(draft, block.key, null, 'New category', newCategoryId()))}>+ Add category</button>
                {parked && takes(parked, block.key) && parked.key !== blockKey && (
                  <button type="button" className={s.place} aria-label={`Place at the end of ${block.title}`}
                    onClick={() => { place(block.key, parked.item, { kind: 'end' }); setParked(null); }}>Place at the end</button>
                )}
                {whole && pickUp(block.key, whole, blockKey, block.title)}
                {cashFlow && (
                  <button type="button" className={s.addLink} aria-label={`Add a subtotal to ${block.title}`} title="A running subtotal of everything above it, In less Out"
                    onClick={() => apply(addSubtotal(draft, block.key, 'New subtotal', newSubtotalId()))}>+ Subtotal</button>
                )}
              </span>
            </span>
          </td>
          <td colSpan={span - 2} />
        </tr>
        {renderItems(block.key, items, 1, undefined)}
        {items.length === 0 && (
          <tr className={s.empty}>
            <td colSpan={span}>{spareCount > 0 ? 'Nothing placed yet — its accounts are under Unassigned accounts below.' : 'Nothing stands in this block.'}</td>
          </tr>
        )}
      </Fragment>
    );
  };

  /* Owner 2026-11-25 (unassigned 的可以和上面 assign 的区别掉吗？… 做成一个 table 在下面): what the
     tree does not place is its own table under the tree, never rows of the tree — per block,
     and on the Cash Flow per side. Place, drag a row onto the tree, or Pick up and Place here. */
  const renderUnassigned = () => {
    if (!draft || !data) return null;
    const groups = data.blocks.flatMap((block) => sparesOf(block).map((sp) => ({ block, ...sp })));
    const total = groups.reduce((n, g) => n + g.rows.length, 0);
    const groupTitle = (block: LayoutBlockDef, side: Side | null): string => (side
      ? `${side === 'in' ? 'Receipts' : 'Payments'} (${sideWord(side)}) — the report prints them under Unassigned ${side === 'in' ? 'receipts' : 'payments'} at its foot`
      : `${block.title} — the report prints them under Unassigned at the foot of ${block.title}`);
    return (
      <section className={s.unassigned} aria-label="Unassigned accounts">
        <div className={s.unassignedHead}>
          <h3 className={s.unassignedTitle}>Unassigned accounts{' '}<span className={s.count}>{total}</span></h3>
          <span className={s.sub}>
            {total === 0
              ? 'Every account is placed in the layout above.'
              : `Not in the layout above yet. Place puts one ${cashFlow ? 'inside the first category of its side' : 'at the end of its block'}; or drag it onto a category above, or Pick up and Place here.`}
          </span>
        </div>
        {total > 0 && (
          <div className={s.scroll}>
            <table className={`${s.table} ${s.spareTable}`}>
              <thead>
                <tr>
                  <th>Account No.</th>
                  <th>Name</th>
                  <th className={s.right}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {groups.map(({ block, side, rows }) => rows.length > 0 && (
                  <Fragment key={`${block.key}:${side ?? 'all'}`}>
                    <tr className={s.spareHead} data-unassigned={side ? `${block.key}:${side}` : block.key}>
                      <td colSpan={3}>{groupTitle(block, side)}{' '}<span className={s.count}>{rows.length}</span></td>
                    </tr>
                    {rows.map((a) => {
                      const item: LayoutItem = side ? { kind: 'account', code: a.code, flow: side } : { kind: 'account', code: a.code };
                      const key = `spare:${block.key}:${side ?? 'all'}:${a.code}`;
                      const into = side === null ? null : sideCategory(block.key, side);
                      const noSide = side !== null && into === null;
                      return (
                        <tr key={a.code} data-kind="spare" className={rowClass(s.spare, key)} {...startDrag(block.key, item, key)}>
                          <td className={s.shrink}>
                            <span className={s.codeCell}>
                              <span className={s.grip} title="Drag onto a category above" aria-hidden><GripVertical {...ICON} /></span>
                              <span className={s.code}>{numberOf(a.code)}</span>
                            </span>
                          </td>
                          <td>{a.name}</td>
                          <td className={`${s.shrink} ${s.right}`}>
                            <span className={s.icons}>
                              {pickUp(block.key, item, key, calledOf(a.code))}
                              <button type="button" className={s.place} aria-label={side ? `Place ${a.code} as ${sideWord(side)}` : `Place ${calledOf(a.code)}`}
                                disabled={noSide}
                                title={side === null ? `At the end of ${block.title}` : into ? `Inside ${into.label}` : `Add an ${sideWord(side)} category first`}
                                onClick={() => placeSpare(block.key, a.code, side)}>
                                Place
                              </button>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  };

  return (
    <InPlaceOfReport>
      <section role="dialog" aria-label={title} className={`${tokens.root} ${s.card}`}>
        <div className={s.head}>
          <div className={s.headText}>
            <h2 className={s.title}>
              <Layers size={16} strokeWidth={1.75} className={s.titleIcon} aria-hidden />
              {title}
              {dirty && <span className={s.tag}>Unsaved changes</span>}
            </h2>
            {data && (
              <div className={s.sub}>
                {data.stored
                  ? `Saved by ${data.updatedBy ?? '—'} on ${fmtDateOrDash(data.updatedAt)} · shared by every company`
                  : 'Follows the Chart of accounts · nothing saved yet · the same for every company'}
              </div>
            )}
          </div>
          <div className={s.actions}>
            <button type="button" className={s.btn} onClick={foldAll} disabled={!draft}>Fold all</button>
            <button type="button" className={s.btn} onClick={unfoldAll} disabled={!draft}>Unfold all</button>
            <button type="button" className={s.btn} onClick={() => void onReset()} disabled={reset.isPending || save.isPending}>Reset to chart</button>
            <button type="button" className={`${s.btn} ${s.btnSolid}`} onClick={() => void onSave()} disabled={!dirty || save.isPending || reset.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className={s.btn} onClick={close} aria-label="Close the layout editor">Close</button>
          </div>
        </div>
        {asking && (
          <div className={s.ask}>
            <AlertTriangle size={16} strokeWidth={1.75} className={s.askIcon} aria-hidden />
            <span className={s.askText}>This layout has changes that are not saved. Close it without them, or keep editing and Save.</span>
            <button type="button" className={s.btn} onClick={() => setAsking(false)}>Keep editing</button>
            <button type="button" className={`${s.btn} ${s.btnDanger}`} onClick={onClose}>Close without saving</button>
          </div>
        )}
        {error && <div role="alert" className={s.problem}>{error}</div>}
        {q.isLoading && <div className={s.status}>Reading the layout…</div>}
        {q.isError && <div className={s.problem}>The layout did not load — close and open it again.</div>}
        {data && draft && (
          <>
            <div className={s.note}>
              Drag a row onto a category to put it inside, onto an account to put it above, or use ↑ ↓. A tick means that
              company shows the category; unticked, its accounts print under Unassigned there.{' '}
              {crossesBlocks(report)
                ? 'A line, a group or a whole block may go to another block: its own figures stay as they are, the totals and the gross profit follow, the net profit stays.'
                : 'The block an account belongs to follows its section on the chart of accounts.'}
              {' '}Accounts not in the layout yet are listed under Unassigned accounts, below it.
              {data.accounts.some((a) => isRebateKey(a.code)) && ' An Estimate is a line of Performance that is no account’s, a supplier’s rebate: it is placed the same way.'}
              {cashFlow && (
                <>
                  {' '}On the Cash flow every top category is In or Out — that decides the sign of its lines and which total they
                  feed; a line's own direction (In, Out, or Net = in − out) may differ, so one account can sit on both sides; a
                  side names its own subtotal line (Rename); a subtotal row sums everything above it, In less Out.
                  {' '}Settlement / Deposit says where a group's or an account line's money prints on the Settlement / Deposit
                  view: all Settlement, all Deposit, or split in parts (1 : 2 = a third Settlement, two thirds Deposit); a group
                  or a line left as above follows the group it sits in, and a line's own choice wins over its group's. A
                  customer's order payment goes by the payment itself.
                </>
              )}
            </div>
            {parked && (
              <div className={s.parked} role="status">
                <Hand {...ICON} aria-hidden />
                <span className={s.askText}>{`Moving ${parked.item.kind === 'account' ? calledOf(parked.item.code) : parked.item.label}: scroll to where it goes and press Place here (Place inside for a category). Esc cancels.`}</span>
                <button type="button" className={s.btn} onClick={() => setParked(null)}>Cancel</button>
              </div>
            )}
            <div className={s.scroll} ref={scrollRef}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Account No.</th>
                    <th>Name</th>
                    {cashFlow && <th>Direction</th>}
                    {cashFlow && <th>Settlement / Deposit</th>}
                    {companies.map((co) => <th key={co.id} className={s.center}>{co.code}</th>)}
                    <th className={s.center}>Order</th>
                    <th className={s.right}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>{data.blocks.map(renderBlock)}</tbody>
              </table>
            </div>
            {renderUnassigned()}
          </>
        )}
      </section>
    </InPlaceOfReport>
  );
};
