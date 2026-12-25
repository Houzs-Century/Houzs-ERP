/** The Cash Flow by debtor / creditor: how a party's row is keyed and named, one rule for the actual report and
    its forecasts, so a party's money and what is forecast for it stand on one line (owner 2026-12-21 「做」: the
    forecast also by debtor / creditor). Pure: no reads. */

import { AC_DEBTOR_CODE } from '../services/autocount-writeback';
import type { CashLeg } from './cashflow-pnl-forecast';
import { apControlRole } from './rules';
import { partyNameKey } from './typed-text';

const NO_NAME = '—';

/** What a party's row is keyed by, under its control account: its code (owner 2026-09-08: one customer, one code),
    else its name; the book's cash customer code is on many people's orders, so there the name tells them apart. */
export function partyRowKey(code: string | null, name: string | null): string {
  const named = partyNameKey(name) ?? NO_NAME;
  const c = String(code ?? '').trim();
  if (c === '') return named;
  return c === AC_DEBTOR_CODE ? `${c}:${named}` : c;
}

/** A party's row as the report names it. */
export const partyRowName = (name: string | null, accountName: string): string => `${String(name ?? '').trim() || '(no party)'} · ${accountName}`;

type Control = { code: string; name: string };
/** The debtor control, the trade creditors' and the other creditors'. */
export type PartyControls = { ar: Control; ap: Control; apOther: Control };

/** The forecast's money by debtor / creditor: a customer's or a supplier's on its control account, a row a party —
    not split into Deposit and Settlement, as the actual rows are not; money with no party named stays on its account. */
export function legsByParty(legs: readonly CashLeg[], controls: PartyControls): CashLeg[] {
  return legs.map((l): CashLeg => {
    if (l.who === null) return l;
    const control = l.who.kind === 'customer' ? controls.ar : apControlRole(l.who.code) === 'AP_OTHER' ? controls.apOther : controls.ap;
    const { group: _group, ...rest } = l;
    return { ...rest, code: control.code, key: `${control.code}:${partyRowKey(l.who.code, l.party)}`, name: partyRowName(l.party, control.name) };
  });
}
