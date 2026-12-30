import type { ReactNode } from 'react';
import type { MonthlyLine } from '../../../vendor/scm/lib/report-monthly';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { cellText, type Cell, type Reading, type StatementColumn, type Unit } from './boardReportModel';
import css from './BoardReport.module.css';

export type SheetInfo = { company: string; month: string; of: number };

/** One A4 page: its title, its one sentence, its figures, its foot. */
export function Sheet({ info, page, title, sentence, children }: { info: SheetInfo; page: number; title: string; sentence: string | null; children: ReactNode }) {
  return (
    <section className={css.sheet} aria-label={title} data-page={page}>
      <header className={css.sheetHead}>
        <span className={css.sheetTitle}>{title}</span>
        <span className={css.sheetMonth}>{info.month}</span>
      </header>
      {page === 1 && <p className={css.company}>{info.company}</p>}
      {sentence !== null && <p className={css.sentence}>{sentence}</p>}
      <div className={css.sheetBody}>{children}</div>
      <footer className={css.sheetFoot}>
        <span>{info.company} · Board report · {info.month}</span>
        <span>Page {page} of {info.of}</span>
      </footer>
    </section>
  );
}

export const Heading = ({ children }: { children: ReactNode }) => <h3 className={css.heading}>{children}</h3>;
export const Note = ({ children }: { children: ReactNode }) => <p className={css.note}>{children}</p>;

/** What stands where a figure could not be read: said in words, so it cannot pass for a zero. */
export const Unread = ({ what, reason }: { what: string; reason: string }) => (
  <p className={css.unread} role="alert"><b>{what} could not be read.</b> {reason} This is a reading problem, not a zero.</p>
);

/** Draws a read once it is there; till then says it is being read, and why where it could not be. */
export function Read<T>({ reading, what, children }: { reading: Reading<T>; what: string; children: (data: T) => ReactNode }) {
  if (reading.state === 'waiting') return <p className={css.waiting}>Reading {what}…</p>;
  if (reading.state === 'failed') return <Unread what={what.charAt(0).toUpperCase() + what.slice(1)} reason={reading.reason} />;
  return <>{children(reading.data)}</>;
}

export type Tile = { label: string; cell: Cell; unit: Unit; sub: string | null };
export const Tiles = ({ tiles }: { tiles: Tile[] }) => (
  <dl className={css.tiles}>
    {tiles.map((t) => (
      <div key={t.label} className={css.tile}>
        <dt>{t.label}</dt>
        <dd className={t.cell.kind === 'value' ? (t.cell.value < 0 ? css.negative : undefined) : css.tileWord}>
          {t.cell.kind === 'value' && t.unit === 'sen' ? <small>RM </small> : null}{cellText(t.cell, t.unit)}
        </dd>
        {t.sub !== null && <dd className={css.tileSub}>{t.sub}</dd>}
      </div>
    ))}
  </dl>
);

export type Column = { key: string; label: string; wide?: boolean; narrow?: boolean };
export type Row = { key: string; name: string; strong?: boolean; depth?: number; cells: Partial<Record<string, { text: string; negative?: boolean }>> };

/** A table of figures; on a phone a column marked `wide` is left to the sheet. */
export const Figures = ({ first, columns, rows, foot }: { first: string; columns: Column[]; rows: Row[]; foot: Row | null }) => {
  const line = (r: Row) => (
    <tr key={r.key} className={r.strong ? css.strong : undefined} data-row={r.key}>
      <th scope="row" style={r.depth ? { paddingLeft: `${r.depth * 9}px` } : undefined}>{r.name}</th>
      {columns.map((c) => {
        const cell = r.cells[c.key];
        return <td key={c.key} data-col={c.key} className={[c.wide ? css.sheetOnly : '', cell?.negative ? css.negative : ''].join(' ')}>{cell?.text ?? ''}</td>;
      })}
    </tr>
  );
  return (
    <table className={css.figures}>
      <thead><tr><th scope="col">{first}</th>{columns.map((c) => <th key={c.key} scope="col" className={[c.wide ? css.sheetOnly : '', c.narrow ? css.narrow : ''].join(' ')}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.map(line)}</tbody>
      {foot && <tfoot>{line({ ...foot, strong: true })}</tfoot>}
    </table>
  );
};

export const senCell = (sen: number | null | undefined): { text: string; negative?: boolean } =>
  (sen === null || sen === undefined ? { text: '—' } : { text: fmtSenPlain(sen), negative: sen < 0 });
export const pctCell = (pct: number | null | undefined): { text: string; negative?: boolean } =>
  (pct === null || pct === undefined ? { text: '—' } : { text: `${pct.toFixed(1)}%`, negative: pct < 0 });

/** Each column in its own state; `outside` names the columns the books hold nothing for. */
export function Statement({ columns, lines, first, outside }: { columns: StatementColumn[]; lines: MonthlyLine[]; first: string; outside: readonly string[] }) {
  const main = columns[0]!;
  const word = (c: StatementColumn): string | null => {
    if (c.reading.state === 'waiting') return 'reading…';
    if (c.reading.state === 'failed') return 'not read';
    return outside.includes(c.key) ? 'not in the books' : null;
  };
  const shown: Column[] = columns.flatMap((c, i): Column[] => {
    const why = word(c);
    const head: Column = { key: c.key, label: why ? `${c.label} (${why})` : c.label, wide: i > 1 };
    return i === 0 ? [head, { key: 'pct', label: '%', narrow: true }] : [head];
  });
  const rows = lines.map((l): Row => {
    const heading = l.kind === 'block';
    const cells: Row['cells'] = {};
    for (const c of columns) cells[c.key] = heading ? { text: '' } : word(c) ? { text: '—' } : senCell(l.cells[c.key]?.amountSen);
    cells.pct = heading || word(main) ? { text: '' } : pctCell(l.cells[main.key]?.pct);
    return { key: l.id, name: l.label, depth: l.depth, strong: l.kind === 'block' || l.kind === 'total' || l.kind === 'net', cells };
  });
  return <Figures first={first} columns={shown} rows={rows} foot={null} />;
}
