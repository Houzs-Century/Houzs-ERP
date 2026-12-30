import { fmtAxis, scaleOf } from '../DashboardChart';
import css from './BoardReport.module.css';

export type BoardSeries = { key: string; label: string; color: string; values: Array<number | null> };

type Size = { width: number; height: number; left: number; font: number };
const WIDE: Size = { width: 700, height: 190, left: 52, font: 10.5 };
const NARROW: Size = { width: 340, height: 190, left: 42, font: 10.5 };
const TOP = 16;
const BOTTOM = 22;

function Drawing({ size, months, series, label }: { size: Size; months: string[]; series: BoardSeries[]; label: string }) {
  const { width, height, left, font } = size;
  const scale = scaleOf(series.flatMap((x) => x.values));
  const plotH = height - TOP - BOTTOM;
  const slot = (width - left - 4) / months.length;
  const y = (v: number): number => TOP + plotH - ((v - scale.lo) / (scale.hi - scale.lo)) * plotH;
  const barW = Math.min((slot * 0.72) / series.length, 26);
  const showEvery = size === NARROW ? 2 : 1;
  const named = (i: number): boolean => (months.length - 1 - i) % showEvery === 0;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className={size === WIDE ? css.chartWide : css.chartNarrow}>
      {scale.ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={width - 4} y1={y(t)} y2={y(t)} className={t === 0 ? css.chartZero : css.chartGrid} />
          <text x={left - 6} y={y(t) + 3.5} textAnchor="end" fontSize={font} className={css.chartText}>{fmtAxis(t, 'sen')}</text>
        </g>
      ))}
      {months.map((m, i) => {
        const centre = left + slot * i + slot / 2;
        const start = centre - (barW * series.length + 2 * (series.length - 1)) / 2;
        const known = series.some((x) => x.values[i] !== null);
        return (
          <g key={m}>
            {series.map((x, k) => {
              const v = x.values[i];
              if (typeof v !== 'number') return null;
              const [a, b] = [y(Math.max(v, 0)), y(Math.min(v, 0))];
              return (
                <rect key={x.key} x={start + k * (barW + 2)} y={a} width={barW} height={Math.max(b - a, v === 0 ? 0 : 1)} rx={2} fill={x.color} data-bar={`${x.key}:${i}`}>
                  <title>{`${m} ${x.label}: RM ${fmtAxis(v, 'sen')}`}</title>
                </rect>
              );
            })}
            {series.length === 1 && size === WIDE && typeof series[0]!.values[i] === 'number' && (
              <text x={centre} y={y(Math.max(series[0]!.values[i], 0)) - 4} textAnchor="middle" fontSize={9.5} className={css.chartText}>{fmtAxis(series[0]!.values[i], 'sen')}</text>
            )}
            {!known && <text x={centre} y={y(0) - 4} textAnchor="middle" fontSize={font} className={css.chartText}>–</text>}
            {named(i) && <text x={centre} y={height - 6} textAnchor="middle" fontSize={font} className={css.chartText}>{m.slice(0, 3)}{m.slice(5)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

/** Bars month by month, drawn once for the sheet and once for a phone; the stylesheet shows the one that fits, so a phone can
    print the sheet without anything being measured again. */
export function BoardChart({ title, months, series }: { title: string; months: string[]; series: BoardSeries[] }) {
  return (
    <figure className={css.chart}>
      <figcaption className={css.chartTitle}>
        {title}
        {series.length > 1 && series.map((x) => (
          <span key={x.key} className={css.legend}><span className={css.swatch} style={{ background: x.color }} aria-hidden />{x.label}</span>
        ))}
      </figcaption>
      <Drawing size={WIDE} months={months} series={series} label={title} />
      <Drawing size={NARROW} months={months} series={series} label={title} />
    </figure>
  );
}
