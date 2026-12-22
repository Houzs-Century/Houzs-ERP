import styles from '../ProductModelDetail.module.css';
import { seriesTick, toggleSeries } from './fabricPoolChips';

const NO_COLOURS: readonly string[] = [];

/** One chip per fabric series for a Model's fabric pool (2990-0082). */
export function FabricSeriesChips({
  series, coloursBySeries, pool, onChange,
}: {
  series: readonly string[];
  coloursBySeries: ReadonlyMap<string, readonly string[]>;
  pool: readonly string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <div className={styles.chipRow}>
      {series.map((id) => {
        const colours = coloursBySeries.get(id) ?? NO_COLOURS;
        const tick = seriesTick(pool, id, colours);
        const part = tick.state === 'some';
        return (
          <button
            key={id}
            type="button"
            aria-pressed={part ? 'mixed' : tick.state === 'all'}
            className={`${styles.chip} ${tick.state === 'all' ? styles.chipOn : ''} ${part ? styles.chipPart : ''}`}
            title={part ? `${tick.picked} of ${colours.length} colours ticked. Click to tick the whole series.` : undefined}
            onClick={() => onChange(toggleSeries(pool, id, colours))}
          >
            {part ? `${id} · ${tick.picked}/${colours.length}` : id}
          </button>
        );
      })}
    </div>
  );
}
