
import { Children, createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, FileSpreadsheet, Layers, MoreHorizontal, Printer } from 'lucide-react';
import { useSmallViewport } from '../../../hooks/useSmallViewport';
import type { ReportSheet } from '../../../vendor/scm/lib/report-sheet';
import s from './ReportShell.module.css';

/** What the shell lends the report inside it: where its header buttons go,
 *  and the setter of its grey line. */
export type ShellSlots = {
  actionsHost: HTMLElement | null;
  setSubtitle: (text: string | null) => void;
  inPlaceHost: HTMLElement | null;
  setInPlace: (on: boolean) => void;
  viewsHost: HTMLElement | null;
};

export const ShellContext = createContext<ShellSlots | null>(null);

/** A report's header buttons: in the shell's header, or where they stand when
 *  the report is drawn on its own. */
export function ReportHeaderActions({ children }: { children: ReactNode }) {
  const slots = useContext(ShellContext);
  if (!slots) return <>{children}</>;
  return slots.actionsHost ? createPortal(children, slots.actionsHost) : null;
}

/** What a P&L offers to choose beside the P&L's views, on their row; where it stands when the report is drawn on its own. */
export function ReportViews({ children }: { children: ReactNode }) {
  const slots = useContext(ShellContext);
  if (!slots) return <div className={s.views}>{children}</div>;
  return slots.viewsHost ? createPortal(children, slots.viewsHost) : null;
}

/** The grey line under the report's title (the period it shows). */
export function useReportSubtitle(text: string | null): void {
  const slots = useContext(ShellContext);
  const set = slots?.setSubtitle;
  useEffect(() => {
    if (!set) return undefined;
    set(text);
    return () => set(null);
  }, [set, text]);
}

/** Draws its children in place of the report (the Layout editor, batch 6
 *  §5.12): while it is mounted the report below the header and the header's
 *  buttons step aside — hidden, not unmounted, so the report keeps its state —
 *  and come back when it closes. Outside a shell it renders where it stands. */
export function InPlaceOfReport({ children }: { children: ReactNode }) {
  const slots = useContext(ShellContext);
  const set = slots?.setInPlace;
  useEffect(() => {
    if (!set) return undefined;
    set(true);
    return () => set(false);
  }, [set]);
  if (!slots) return <>{children}</>;
  return slots.inPlaceHost ? createPortal(children, slots.inPlaceHost) : null;
}

/** The white card under the header: the date range first, then the report's own tools. */
export function ReportToolbar({ children, label = 'Report tools' }: { children: ReactNode; label?: string }) {
  const small = useSmallViewport();
  const [open, setOpen] = useState(false);
  const [period, ...options] = Children.toArray(children);
  if (!small || options.length === 0) return <div className={s.toolbar} role="toolbar" aria-label={label}>{children}</div>;
  return (
    <div className={s.toolbar} role="toolbar" aria-label={label}>
      <div className={s.toolbarPeriod}>{period}</div>
      <button type="button" className={s.btn} aria-expanded={open} onClick={() => setOpen((x) => !x)}>{open ? 'Hide options' : 'Options'}</button>
      <div className={s.toolbarOptions} hidden={!open}>{options}</div>
    </div>
  );
}

/** Layout (where the report has one) · Excel · PDF · Print, made from the
 *  report's sheet — the screen as shown. PDF opens the preview (with its own
 *  Download and Print); Print prints that same PDF. The builders load on the
 *  press, so a report that never exports never downloads them. */
export function ReportExports({ sheet, fileBase, onLayout, layoutOn = false, onPdf, onExcel }: {
  sheet?: () => ReportSheet | null;
  fileBase: string;
  onLayout?: () => void;
  layoutOn?: boolean;
  onPdf?: (action: 'preview' | 'print') => Promise<void>;
  onExcel?: () => void;
}) {
  const excel = async () => {
    if (onExcel) { onExcel(); return; }
    const sh = sheet?.();
    if (!sh) return;
    const { downloadReportXlsx } = await import('../../../vendor/scm/lib/report-sheet-xlsx');
    await downloadReportXlsx(sh, `${fileBase}.xlsx`);
  };
  const pdf = async (action: 'preview' | 'print') => {
    if (onPdf) { await onPdf(action); return; }
    const sh = sheet?.();
    if (!sh) return;
    const { generateReportPdf } = await import('../../../vendor/scm/lib/report-sheet-pdf');
    await generateReportPdf(sh, { fileName: `${fileBase}.pdf`, action });
  };
  return (
    <>
      {onLayout && (
        <button type="button" className={`${s.btn} ${layoutOn ? s.btnOn : ''}`} aria-pressed={layoutOn} onClick={onLayout}>
          <Layers size={14} strokeWidth={1.75} aria-hidden />Layout
        </button>
      )}
      <button type="button" className={s.btn} onClick={() => { void excel(); }}>
        <FileSpreadsheet size={14} strokeWidth={1.75} aria-hidden />Excel
      </button>
      <button type="button" className={s.btn} onClick={() => { void pdf('preview'); }}>
        <FileDown size={14} strokeWidth={1.75} aria-hidden />PDF
      </button>
      <button type="button" className={s.btn} onClick={() => { void pdf('print'); }}>
        <Printer size={14} strokeWidth={1.75} aria-hidden />Print
      </button>
    </>
  );
}

/** Save, for a report that keeps what is typed on it, and whether there is anything to: in the header, in reach however far
 *  down the table is read. */
export function ReportSave({ dirty, saving, onSave }: { dirty: boolean; saving: boolean; onSave: () => void }) {
  return (
    <>
      {dirty && <span className={s.unsaved}>Unsaved changes</span>}
      <button type="button" className={`${s.btn} ${s.btnSave} ${dirty ? '' : s.btnIdle}`} onClick={onSave} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    </>
  );
}

/** The header's ⋯ (batch 6 §5.11): what a report keeps beside Excel · PDF ·
 *  Print — its CSV, its Charts PNG. Closes on a pick, a click outside or Escape. */
export function ReportMore({ items, label = 'More' }: {
  items: ReadonlyArray<{ label: string; onClick: () => void; disabled?: boolean }>;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div ref={ref} className={s.moreWrap}>
      <button type="button" className={`${s.btn} ${s.moreBtn}`} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}>
        <MoreHorizontal size={15} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div className={s.moreMenu} role="menu" aria-label={label}>
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" className={s.moreItem} disabled={it.disabled}
              onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A labelled tool in the toolbar card: a small grey name, then its control. */
export function ReportTool({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className={s.tool}>
      {label && <span className={s.toolLabel}>{label}</span>}
      {children}
    </div>
  );
}

/** A segmented control: one of a few, the one in use white on the grey track. */
export function Segmented<T extends string | number>({ options, value, onChange, label }: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className={s.segs} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" className={`${s.seg} ${o.value === value ? s.segOn : ''}`}
          aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Tick boxes: any of a few, each with its name. `ticked` keeps the options' order. */
export function TickBoxes({ options, ticked, onChange, label }: {
  options: ReadonlyArray<{ key: string; label: string }>;
  ticked: readonly string[];
  onChange: (ticked: string[]) => void;
  label: string;
}) {
  const flip = (key: string, on: boolean) => onChange(options.map((o) => o.key).filter((k) => (k === key ? on : ticked.includes(k))));
  return (
    <div className={s.ticks} role="group" aria-label={label}>
      {options.map((o) => (
        <label key={o.key} className={s.tick}>
          <input type="checkbox" checked={ticked.includes(o.key)} onChange={(e) => flip(o.key, e.target.checked)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

/** An on / off switch with its words beside it. */
export function ReportSwitch({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={s.switch} onClick={() => onChange(!on)}>
      <span className={`${s.switchTrack} ${on ? s.switchOn : ''}`} aria-hidden><span className={s.switchKnob} /></span>
      {children}
    </button>
  );
}

export type ReportTileTone = 'plain' | 'good' | 'late';
export type ReportTile = {
  key: string;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: ReportTileTone;
  dot?: string;
  onClick?: () => void;
  on?: boolean;
};

/** The figures over a report: label, figure, a line under it. `pending` shows
 *  each figure as a shimmer, never a zero that reads as a fact. */
export function ReportTiles({ tiles, label, pending = false }: { tiles: ReportTile[]; label: string; pending?: boolean }) {
  return (
    <div className={s.tiles} role="group" aria-label={label} style={{ '--tile-cols': String(Math.min(tiles.length, 7)) } as React.CSSProperties}>
      {tiles.map((t) => {
        const body = (
          <>
            <span className={s.tileLabel}>{t.dot && <span className={s.tileDot} style={{ background: t.dot }} aria-hidden />}{t.label}</span>
            <span className={s.tileValue}>{pending ? <span className={`skeleton ${s.tileSkel}`} aria-hidden /> : t.value}</span>
            {t.sub != null && t.sub !== '' && <span className={s.tileSub}>{pending ? '' : t.sub}</span>}
          </>
        );
        const cls = [s.tile, t.tone === 'late' ? s.tileLate : t.tone === 'good' ? s.tileGood : '', t.on ? s.tileOn : ''].join(' ');
        return t.onClick ? (
          <button key={t.key} type="button" className={cls} aria-pressed={Boolean(t.on)} onClick={t.onClick}>{body}</button>
        ) : (
          <div key={t.key} className={cls}>{body}</div>
        );
      })}
    </div>
  );
}

/** A line in place of the report: what is needed before it can show, or what failed. */
export function ReportMessage({ tone = 'calm', children }: { tone?: 'calm' | 'error'; children: ReactNode }) {
  return <p className={tone === 'error' ? s.error : s.message} role={tone === 'error' ? 'alert' : 'status'}>{children}</p>;
}
