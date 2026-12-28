// ----------------------------------------------------------------------------
// ReceiptCustomerForm — the customer's details on ONE official receipt, in place
// of the receipt (owner 2026-12-28: 只改这张收据; 名字、电话、地址, 再加 Email). Only
// the fields that changed are sent. A typed name and address are kept in capitals,
// as in every Finance document; one that is not touched, or is the order's own
// again, shows and keeps the case it has.
// ----------------------------------------------------------------------------

import { useState, type ReactNode } from 'react';
import { formatPhone } from '../../../../../shared/src/vendor/shared/phone';
import { useLeaveGuard } from '../../../hooks/useLeaveGuard';
import { useToastOptional } from '../../../hooks/useToast';
import { PhoneInput } from '../../../vendor/scm/components/PhoneInput';
import { SAVE_HOTKEY_HINT, useSaveHotkey } from '../../../vendor/scm/lib/use-save-hotkey';
import { DocFormShell } from './MoneyInDocPage';
import { useSaveReceiptCustomer, type OfficialReceiptRow, type ReceiptCustomer } from './moneyInDocQueries';
import ui from '../MoneyIn.module.css';

type Field = 'name' | 'phone' | 'address' | 'email';
type Values = Record<Field, string>;
const FIELDS: readonly Field[] = ['name', 'phone', 'address', 'email'];

const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Something went wrong.');
const valuesOf = (c: ReceiptCustomer): Values => ({
  name: c.name ?? '', phone: c.phone ?? '', address: c.addressLines.join('\n'), email: c.email ?? '',
});

/** A customer detail as a sentence says it: a phone spaced, an address on one line. */
export const customerWords = (field: string, value: string): string =>
  (field === 'phone' ? formatPhone(value) : value.split('\n').join(', '));

/** The same detail, whatever its capitals or a phone's spacing. */
export const sameCustomer = (field: string, a: string, b: string): boolean =>
  customerWords(field, a).trim().toUpperCase() === customerWords(field, b).trim().toUpperCase();

export function ReceiptCustomerForm({ receipt, order, onClose }: {
  receipt: OfficialReceiptRow;
  order: ReceiptCustomer | null;
  onClose: () => void;
}) {
  const toast = useToastOptional();
  const save = useSaveReceiptCustomer();
  const [was] = useState<Values>(() => valuesOf({
    name: receipt.customer_name, phone: receipt.phone ?? null, addressLines: receipt.address_lines ?? [], email: receipt.email ?? null,
  }));
  const [v, setV] = useState<Values>(was);
  const [error, setError] = useState<string | null>(null);
  const orders = order ? valuesOf(order) : null;
  const changed = FIELDS.filter((k) => v[k] !== was[k]);
  const { allowLeave } = useLeaveGuard(changed.length > 0, ['form']);
  const saving = save.isPending;
  const nameless = v.name.trim() === '';
  const set = (field: Field, value: string) => setV((p) => ({ ...p, [field]: value }));
  const typed = (field: Field): '' | undefined => (v[field] !== was[field] && v[field] !== orders?.[field] ? '' : undefined);

  const submit = () => {
    if (saving || nameless || changed.length === 0) return;
    setError(null);
    save.mutate({ id: receipt.id, body: Object.fromEntries(changed.map((k) => [k, v[k]])) }, {
      onSuccess: (res) => {
        allowLeave();
        if (res.unchanged) toast?.info('Nothing changed'); else toast?.success(`${receipt.or_number} saved`);
        onClose();
      },
      onError: (e) => setError(errText(e)),
    });
  };
  useSaveHotkey(submit, !saving);

  const orderSays = (field: Field): ReactNode => {
    const theirs = orders?.[field] ?? '';
    if (!theirs || sameCustomer(field, v[field], theirs)) return null;
    const paper = field === 'name' && receipt.payment_source === 'SIPAY' ? 'invoice' : 'order';
    return (
      <div className={ui.formHint}>
        On the {paper}: {customerWords(field, theirs)}{' '}
        <button type="button" className={ui.actLink} aria-label={`Use the ${paper}'s ${field}`} onClick={() => set(field, theirs)}>Use it</button>
      </div>
    );
  };

  return (
    <DocFormShell title={`Edit customer · ${receipt.or_number}`} backLabel={receipt.or_number} onBack={onClose} bare>
      <div className={ui.formGrid}>
        <div className={`${ui.formCard} ${ui.formFields}`}>
          <div className={`${ui.formField} ${ui.formFull}`}>
            <label>
              <span className={ui.formLabel}>Name</span>
              <input className={ui.formInput} value={v.name} data-upper={typed('name')} aria-invalid={nameless}
                onChange={(e) => set('name', e.target.value)} />
            </label>
            {orderSays('name')}
          </div>
          <div className={ui.formField}>
            <span className={ui.formLabel}>Phone</span>
            <PhoneInput className={ui.formInput} value={v.phone} aria-label="Phone" onChange={(phone) => set('phone', phone)} />
            {orderSays('phone')}
          </div>
          <div className={ui.formField}>
            <label>
              <span className={ui.formLabel}>Email</span>
              <input type="email" className={ui.formInput} value={v.email} onChange={(e) => set('email', e.target.value)} />
            </label>
            <div className={ui.formHint}>Prints only when it is filled in.</div>
            {orderSays('email')}
          </div>
          <div className={`${ui.formField} ${ui.formFull}`}>
            <label>
              <span className={ui.formLabel}>Address</span>
              <textarea className={`${ui.formInput} ${ui.formArea}`} rows={Math.max(4, v.address.split('\n').length)} value={v.address} data-upper={typed('address')}
                onChange={(e) => set('address', e.target.value)} />
            </label>
            <div className={ui.formHint}>Each line prints on its own line.</div>
            {orderSays('address')}
          </div>
        </div>
        <aside className={ui.side} aria-label="Save">
          <div className={ui.sideBooks}>Only this receipt changes. The order, its other receipts, the payment and the books stay as they are.</div>
          {nameless && <div className={ui.sideWhy}>Type the customer’s name.</div>}
          {error && <div role="alert" className={`${ui.sideWhy} ${ui.sideBad}`}>{error}</div>}
          <div className={ui.sideButtons}>
            <button type="button" className={ui.btn} onClick={onClose} disabled={saving}>Cancel</button>
            <span className={ui.grow} />
            <button type="button" className={`${ui.btn} ${ui.btnPrimary}`} onClick={submit} disabled={saving || nameless || changed.length === 0}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
          <span className={ui.hint}>{SAVE_HOTKEY_HINT}</span>
        </aside>
      </div>
    </DocFormShell>
  );
}
