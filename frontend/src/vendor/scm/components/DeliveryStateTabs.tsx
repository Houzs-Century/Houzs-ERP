import { DELIVERY_STATES, DELIVERY_STATE_LABEL } from '../lib/delivery-planning-queries';
import { POSTAGE_TAB, POSTAGE_TAB_LABEL } from '../lib/postage-planning';

/** The tab row of Delivery Planning: the lorry tabs, then Postage Planning unless `postage` is null (turned off). Its `count` null = not counted yet. */
export function DeliveryStateTabs({ active, counts, postage, onChange }: {
  active: string; counts: Partial<Record<string, number>>; postage: { count: number | null } | null; onChange: (state: string) => void;
}) {
  const tabs = [
    { key: 'ALL', label: 'All', count: counts.ALL ?? 0 },
    ...DELIVERY_STATES.map((s) => ({ key: s as string, label: DELIVERY_STATE_LABEL[s], count: counts[s] ?? 0 })),
    ...(postage ? [{ key: POSTAGE_TAB, label: POSTAGE_TAB_LABEL, count: postage.count }] : []),
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border pb-0.5">
      {tabs.map((t) => {
        const on = active === t.key;
        const overdue = t.key === 'OVERDUE';
        return (
          <button
            key={t.key}
            type="button"
            className={[
              'inline-flex h-[34px] items-center gap-2 whitespace-nowrap border-b-2 px-3 text-[12px] font-semibold transition-colors duration-150',
              overdue ? 'text-err' : on ? 'text-primary-ink' : 'text-ink-muted hover:text-ink',
              on ? (overdue ? 'border-err' : 'border-primary-ink') : 'border-transparent',
            ].join(' ')}
            onClick={() => onChange(t.key)}
          >
            {t.label}
            {t.count !== null && (
              <span
                className={[
                  'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-[5px] font-mono text-[11px] font-bold tabular-nums',
                  on ? (overdue ? 'bg-err/10 text-err' : 'bg-primary-soft text-primary-ink') : 'bg-surface-dim text-ink-muted',
                ].join(' ')}
              >
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
