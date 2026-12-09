// ----------------------------------------------------------------------------
// OPEX ▸ Setup ▸ group target per showroom (v5, owner 2026-12-09).
//
// 「A 每间自己设」: each showroom is judged on its own group target. A showroom
// left blank here is judged on the scheme's group target in the rate ladder
// above, which is how every showroom was judged before. The showrooms listed
// are the ones salespeople are registered under (Setup ▸ Salespeople).
// ----------------------------------------------------------------------------

import { useMemo, useState } from 'react';
import { Store } from 'lucide-react';
import {
  useClearShowroomTarget, useCommissionConfig, useCommissionProfiles, useSaveShowroomTarget,
  useShowroomTargets,
} from '../../lib/commission-api';
import { hrErrorMessage } from '../../lib/hr-wire';
import { fmtSen, rmToSen, senToRm } from '../../lib/commission-format';
import styles from './Opex.module.css';

export const SetupShowroomTargets = ({ canManage }: { canManage: boolean }) => {
  const config = useCommissionConfig();
  const profiles = useCommissionProfiles();
  const targets = useShowroomTargets();
  const save = useSaveShowroomTarget();
  const clear = useClearShowroomTarget();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rowError, setRowError] = useState<Record<string, string | null>>({});

  const rooms = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of profiles.data ?? []) if (!m.has(p.showroomId)) m.set(p.showroomId, p.showroomName);
    return [...m.entries()]
      .map(([id, name]) => ({ id, name: name || id }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [profiles.data]);
  const ownOf = useMemo(
    () => new Map((targets.data ?? []).map((t) => [t.showroomId, t.thresholdCenti])),
    [targets.data],
  );

  if (config.isLoading || profiles.isLoading || targets.isLoading) return <p className={styles.muted}>Loading…</p>;
  const loadError = config.error ?? profiles.error ?? targets.error;
  if (loadError) return <p className={styles.error}>{hrErrorMessage(loadError)}</p>;
  const schemeCenti = config.data?.showroomKpiThresholdCenti ?? 0;

  const run = async (id: string, act: () => Promise<unknown>) => {
    setRowError((e) => ({ ...e, [id]: null }));
    try {
      await act();
      setDraft((d) => { const n = { ...d }; delete n[id]; return n; });
    } catch (e) {
      setRowError((r) => ({ ...r, [id]: hrErrorMessage(e) }));
    }
  };

  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>
          <Store size={16} strokeWidth={1.75} /> Group target per showroom
        </h2>
      </div>
      <p className={styles.cardHint}>
        Each showroom&rsquo;s group sales are judged on its own target. Leave one blank to use the
        scheme&rsquo;s group target ({fmtSen(schemeCenti)}). A salesperson switched out of group
        sales under Salespeople is left out of their showroom&rsquo;s total.
      </p>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Showroom</th>
              <th className={styles.num}>Judged on</th>
              {canManage && <th>Own target</th>}
            </tr>
          </thead>
          <tbody>
            {rooms.map((r) => {
              const own = ownOf.get(r.id);
              const value = draft[r.id] ?? (own === undefined ? '' : String(senToRm(own)));
              const typed = draft[r.id];
              const parsed = typed === undefined || typed.trim() === '' ? null : Number(typed);
              const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0);
              const busy = save.isPending || clear.isPending;
              return (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td className={styles.num}>
                    {fmtSen(own ?? schemeCenti)}
                    {own === undefined && <span className={styles.tileHint}> · scheme target</span>}
                  </td>
                  {canManage && (
                    <td>
                      <div className={styles.actions}>
                        <span className={styles.suffixField}>
                          <span className={styles.suffix}>RM</span>
                          <input
                            type="number" min={0} step={1000} inputMode="decimal"
                            aria-label={`Own target for ${r.name}`}
                            value={value}
                            placeholder={String(senToRm(schemeCenti))}
                            onChange={(e) => setDraft((d) => ({ ...d, [r.id]: e.target.value }))}
                          />
                        </span>
                        <button
                          type="button" className={styles.btn}
                          disabled={busy || invalid || parsed === null}
                          onClick={() => void run(r.id, () => save.mutateAsync({
                            showroomId: r.id, showroomName: r.name, thresholdCenti: rmToSen(parsed ?? 0),
                          }))}
                        >
                          Save
                        </button>
                        {own !== undefined && (
                          <button
                            type="button" className={styles.btn}
                            disabled={busy}
                            onClick={() => void run(r.id, () => clear.mutateAsync(r.id))}
                          >
                            Use scheme target
                          </button>
                        )}
                      </div>
                      {invalid && <p className={styles.error}>Enter an amount of RM 0 or more.</p>}
                      {rowError[r.id] && <p className={styles.error}>{rowError[r.id]}</p>}
                    </td>
                  )}
                </tr>
              );
            })}
            {rooms.length === 0 && (
              <tr className={styles.rowMuted}>
                <td colSpan={canManage ? 3 : 2}>— No salesperson is registered under a showroom yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
