import type { ColumnTint } from './statementColumns';
import s from './ColumnLegend.module.css';

/** One colour of a legend: the column's name and, in a few words, what it holds; a null tint is Actual's plain surface. */
export type LegendItem = { tint: ColumnTint | null; label: string; says: string };

/** What each column colour means, above a table whose actual and forecast columns stand side by side
    (owner 2026-12-22, 「帮我用颜色区分吧，pnl 那边也是，不然看了很乱」). */
export function ColumnLegend({ items }: { items: readonly LegendItem[] }) {
  return (
    <ul className={s.legend} aria-label="What the column colours mean">
      {items.map((it) => (
        <li key={it.label} className={s.item}>
          <span className={s.swatch} data-tint={it.tint ?? 'actual'} aria-hidden />
          <span className={s.name}>{it.label}</span>
          <span className={s.says}>{it.says}</span>
        </li>
      ))}
    </ul>
  );
}
