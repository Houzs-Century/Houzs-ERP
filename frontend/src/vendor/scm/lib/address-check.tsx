import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { serviceConfirm } from './dialog-service';

/** The server's 409 `address_needs_check` (backend scm/lib/address-check.ts). */
export type AddressCheck = {
  docNo: string | null;
  address: string;
  postcode: string;
  city: string;
  postcodes: string[];
  oldCity: string | null;
  companyId: number | null;
};

export function parseAddressCheck(raw: string | null | undefined): AddressCheck | null {
  if (!raw || !raw.includes('"address_needs_check"')) return null;
  try {
    const b = JSON.parse(raw.slice(raw.indexOf('{'))) as Partial<AddressCheck> & { error?: string };
    if (b.error !== 'address_needs_check') return null;
    return {
      docNo: b.docNo ?? null, address: b.address ?? '', postcode: b.postcode ?? '', city: b.city ?? '',
      postcodes: b.postcodes ?? [], oldCity: b.oldCity ?? null, companyId: b.companyId ?? null,
    };
  } catch {
    return null;
  }
}

/** Staff chose Edit address. */
export class AddressNotConfirmedError extends Error {
  constructor(public readonly check: AddressCheck) {
    super(`The address was not confirmed, so it did not go on the Delivery Order. Correct the address or the postcode${check.docNo ? ` on ${check.docNo}` : ''}, then try again.`);
    this.name = 'AddressNotConfirmedError';
  }
}

const mark: CSSProperties = { background: '#fbe3df', color: '#a32a1c', fontWeight: 700, borderRadius: 4, padding: '0 3px' };
const box: CSSProperties = {
  display: 'block', background: 'var(--c-cream, #fff)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)',
  padding: 'var(--space-2) var(--space-3)', margin: 'var(--space-3) 0', whiteSpace: 'normal',
};
const small: CSSProperties = { display: 'block', fontSize: 'var(--fs-12)', opacity: 0.7 };

/** The address with every part that does not belong marked. */
export function CheckedAddress({ check }: { check: AddressCheck }): ReactNode {
  const wrong = [...check.postcodes, ...(check.oldCity ? [check.oldCity] : [])]
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s,]+'));
  if (wrong.length === 0) return check.address;
  return check.address.split(new RegExp(`(${wrong.join('|')})`, 'i')).map((part, i) =>
    i % 2 === 1 ? <mark key={i} style={mark}>{part}</mark> : <Fragment key={i}>{part}</Fragment>);
}

export function AddressCheckReason({ check }: { check: AddressCheck }): ReactNode {
  return (
    <>
      {check.postcodes.length > 0 && <>The address has postcode <b>{check.postcodes.join(', ')}</b>, but the Postcode field is <b>{check.postcode}</b>. </>}
      {check.oldCity && <>You changed the city to <b>{check.city || 'empty'}</b>, but the address still says <b>{check.oldCity}</b>.</>}
    </>
  );
}

/** Asks staff whether the address is correct (owner 2026-12-24). False = Edit address. */
export function confirmAddress(check: AddressCheck): Promise<boolean> {
  return serviceConfirm({
    title: 'Check the delivery address',
    body: (
      <>
        <AddressCheckReason check={check} />
        <span style={box}>
          <span style={small}>{check.docNo ? `${check.docNo} address` : 'Address'}</span>
          <CheckedAddress check={check} />
          <span style={{ ...small, marginTop: 6 }}>Postcode and city</span>
          {`${check.postcode} ${check.city}`.trim()}
        </span>
        If the address is correct, the Delivery Order will use it exactly as shown.
      </>
    ),
    confirmLabel: 'Address is correct, continue',
    cancelLabel: 'Edit address',
    preferCancel: true,
  });
}
