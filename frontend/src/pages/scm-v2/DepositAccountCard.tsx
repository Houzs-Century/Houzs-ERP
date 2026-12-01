// ----------------------------------------------------------------------------
// DepositAccountCard — Recon setup's "Customer deposits" account (owner
// 2026-12-01: 这个户口我能改吗？400是supplier code). Record journal puts a
// customer's money before the order on this account and From deposit on Payments
// not matched yet takes it off (backend acc/customer-deposits). Offered: active
// liability accounts that no document keeps and that have no accounts under
// them; the server refuses anything else, and refuses a change while the old
// account still holds deposits.
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { isControlSpecial, useAccountRoles, useAccounts, useSaveDepositAccount } from '../../vendor/scm/lib/accounting-queries';
import { useToastOptional } from '../../hooks/useToast';
import sp from './finance/SetupParts.module.css';
import css from './SettlementSetup.module.css';

export const DepositAccountCard = () => {
  const rolesQ = useAccountRoles();
  const accountsQ = useAccounts();
  const save = useSaveDepositAccount();
  const toast = useToastOptional();
  const [choice, setChoice] = useState('');
  const [note, setNote] = useState<string | null>(null);

  const accounts = accountsQ.data?.accounts ?? [];
  const controls = new Set([rolesQ.data?.roles.AP, rolesQ.data?.roles.AP_OTHER].filter(Boolean));
  const parents = new Set(accounts.map((a) => a.parent_code).filter(Boolean));
  const current = rolesQ.data?.roles.CUSTOMER_DEPOSITS ?? '';
  const offered = accounts.filter((a) => (a.is_active && a.account_type === 'LIABILITY' && a.acc_money !== true
    && !isControlSpecial(a.special_type) && !controls.has(a.account_code) && !parents.has(a.account_code)) || a.account_code === current);
  const value = choice || current;
  const dirty = !!choice && choice !== current;

  return (
    <section className={css.smallCard} aria-label="Customer deposits account">
      <div className={css.defaultRow}>
        <span className={css.title}>Customer deposits</span>
        <span className={`${sp.cardSub} ${sp.grow}`}>Money paid before the order</span>
        <select className={`${sp.select} ${sp.compact}`} aria-label="Account for customer deposits" value={value}
          onChange={(e) => { setChoice(e.target.value); setNote(null); }}
          disabled={rolesQ.isLoading || accountsQ.isLoading}>
          {!value && <option value="">{rolesQ.isLoading ? 'Loading…' : '— pick a liability account —'}</option>}
          {offered.map((a) => <option key={a.account_code} value={a.account_code}>{`${a.account_code} ${a.account_name}`}</option>)}
        </select>
        {dirty && (
          <button type="button" className={`${sp.btnPrimary} ${sp.small}`} disabled={save.isPending}
            onClick={() => { setNote(null); save.mutate(choice, {
              onSuccess: () => { setChoice(''); toast?.success(`Customer deposits now go to ${choice}`); },
              onError: (e) => setNote(e instanceof Error ? e.message : 'Not saved.'),
            }); }}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
      <div className={sp.hint}>
        Record journal puts a customer&apos;s money here before the order; From deposit on Payments not matched yet takes it.
        It changes only while it holds nothing — open a new liability account in the Chart of accounts first if none fits.
      </div>
      {note && <div className={css.warn}>{note}</div>}
    </section>
  );
};
