// ----------------------------------------------------------------------------
// DepartmentShowroomAccounts — the accounts kept to one showroom on the Department
// P&L (owner 2026-12-16: 「showroom PNL 我要可以单看一个showroom，或多个showroom」): a
// showroom's rent has an account of its own, so Finance picks the account and its
// showroom once, here, and its lines count there by themselves, unless a line names
// another project. Server: backend/src/scm/routes/acc-departments.ts.
// ----------------------------------------------------------------------------

import { useMemo, useState } from 'react';
import { SearchCombo, type ComboOption } from '../../vendor/scm/components/SearchCombo';
import { postableAccounts, useAccounts, type Account } from '../../vendor/scm/lib/accounting-queries';
import { OTHERS, useSaveShowroomAccounts, type ShowroomAccount, type ShowroomUnit } from '../../vendor/scm/lib/department-queries';
import s from './Logistics.module.css';

const SECTIONS: ReadonlySet<string> = new Set(['OTHER INCOMES', 'EXTRA-ORDINARY INCOME', 'EXPENSES', 'TAXATION']);

/** The accounts that can be kept to a showroom: other income's, expenses' and taxation's that take a
    line, and any kept already. */
export function accountChoices(all: Account[], kept: readonly ShowroomAccount[]): ComboOption[] {
  const open = postableAccounts(all).filter((a) => SECTIONS.has(a.section ?? '')).map((a) => ({ value: a.account_code, label: `${a.account_code} · ${a.account_name}` }));
  const closed = kept.filter((k) => !open.some((o) => o.value === k.code)).map((k) => ({ value: k.code, label: `${k.code} · ${k.name}` }));
  return [...open, ...closed].sort((a, b) => a.value.localeCompare(b.value));
}

type Picked = { code: string; showroom: string };
/** What the rows save, or what to fix first. A row with nothing picked is left out. */
export function accountsToSave(rows: readonly Picked[]): { ok: true; accounts: Picked[] } | { ok: false; message: string } {
  const accounts: Picked[] = [];
  for (const { code, showroom } of rows) {
    if (code === '' && showroom === '') continue;
    if (code === '') return { ok: false, message: 'Pick the account of each row, or remove the row.' };
    if (showroom === '') return { ok: false, message: `${code}: pick its showroom.` };
    if (accounts.some((a) => a.code === code)) return { ok: false, message: `${code} is there twice: an account is kept to one showroom.` };
    accounts.push({ code, showroom });
  }
  return { ok: true, accounts };
}

type Row = Picked & { id: number };
const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '6px 0' };
const wide: React.CSSProperties = { width: 420, maxWidth: '100%' };
const strong: React.CSSProperties = { fontWeight: 600, color: 'var(--fin-ink)' };

function AccountsEditor({ accounts, showrooms, onClose }: { accounts: readonly ShowroomAccount[]; showrooms: readonly ShowroomUnit[]; onClose: () => void }) {
  const save = useSaveShowroomAccounts();
  const chart = useAccounts();
  const options = useMemo(() => accountChoices(chart.data?.accounts ?? [], accounts), [chart.data, accounts]);
  const [rows, setRows] = useState<Row[]>(() => (accounts.length > 0
    ? accounts.map((a, id) => ({ id, code: a.code, showroom: a.showroom === OTHERS ? '' : a.showroom }))
    : [{ id: 0, code: '', showroom: '' }]));
  const [problem, setProblem] = useState<string | null>(null);
  const patch = (id: number, over: Partial<Picked>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...over } : r)));
  const onSave = () => {
    const out = accountsToSave(rows);
    setProblem(out.ok ? null : out.message);
    if (out.ok) save.mutate(out.accounts, { onSuccess: onClose });
  };
  return (
    <div role="group" aria-label="Accounts kept to a showroom" style={{ width: '100%' }}>
      {chart.isError && <p role="alert" className={s.problem}>The accounts could not be read — {chart.error instanceof Error ? chart.error.message : String(chart.error)}</p>}
      {rows.map((r, i) => (
        <div key={r.id} style={row}>
          <div style={wide}>
            <SearchCombo fill className={`${s.input} ${s.inputText}`} options={options} value={r.code} onChange={(code) => patch(r.id, { code })} disabled={!chart.data}
              placeholder={chart.data ? '— type to search accounts —' : 'Reading the accounts…'} aria-label={`Account ${i + 1}`} />
          </div>
          <select className={`${s.input} ${s.inputText}`} style={{ width: 190 }} aria-label={`Showroom of account ${i + 1}`} value={r.showroom} onChange={(e) => patch(r.id, { showroom: e.target.value })}>
            <option value="">— its showroom —</option>
            {showrooms.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}
          </select>
          <button type="button" className={s.btn} aria-label={`Remove account ${i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}>Remove</button>
        </div>
      ))}
      <div style={row}>
        <button type="button" className={s.btn} onClick={() => setRows((rs) => [...rs, { id: Math.max(-1, ...rs.map((x) => x.id)) + 1, code: '', showroom: '' }])}>Add account</button>
        <button type="button" className={`${s.btn} ${s.btnSolid}`} disabled={save.isPending} onClick={onSave}>{save.isPending ? 'Saving…' : 'Save'}</button>
        <button type="button" className={s.btn} disabled={save.isPending} onClick={onClose}>Cancel</button>
        {problem && <span role="alert" className={s.problem}>{problem}</span>}
      </div>
    </div>
  );
}

/** The accounts kept to one showroom, its rent say: what is set, and the rows to set it. */
export function ShowroomAccountsBox({ accounts, units }: { accounts: readonly ShowroomAccount[]; units: readonly ShowroomUnit[] }) {
  const [editing, setEditing] = useState(false);
  const showrooms = units.filter((u) => u.key !== OTHERS);
  const homeOf = (a: ShowroomAccount): string => showrooms.find((u) => u.key === a.showroom)?.label ?? 'Others, its showroom is closed';
  return (
    <div className={s.rates} aria-label="Accounts of one showroom">
      <span className={s.rate}>
        <span>
          <span style={strong}>Accounts of one showroom</span> — its rent, say: every line on it counts there, unless the line names another project:{' '}
          {accounts.length === 0 ? 'none set.' : accounts.map((a) => `${a.code} ${a.name} (${homeOf(a)})`).join('; ')}
        </span>
      </span>
      {!editing && <button type="button" className={s.btn} onClick={() => setEditing(true)}>{accounts.length === 0 ? 'Set up' : 'Edit'}</button>}
      {editing && <AccountsEditor accounts={accounts} showrooms={showrooms} onClose={() => setEditing(false)} />}
    </div>
  );
}
