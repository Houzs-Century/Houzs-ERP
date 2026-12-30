import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CenteredModal } from '../components/Modal';

type Recipient = {
  name: string | null; phone: string | null; address1: string | null; address2: string | null;
  city: string | null; postcode: string | null; state: string | null;
};
/** One parcel of the server's 409 `parcel_address_choice` (backend scm/lib/so-shared-parcel.ts). */
export type SharedParcel = { doId: string; doNumber: string | null; otherSos: string[]; keep: Recipient; move: Recipient };
export type ParcelAnswer = 'keep' | 'move';

const BTN = 'min-h-[44px] rounded-md px-4 text-[13px] font-semibold disabled:opacity-50 sm:min-h-[40px]';

const joined = (parts: Array<string | null>, by: string) => parts.filter(Boolean).join(by);
const placeOf = (r: Recipient) => joined([r.address1, r.address2, joined([r.postcode, r.city], ' '), r.state], ', ');

/** Asks where a parcel goes that also carries another SO's goods. Desktop and phone (a bottom sheet there). */
export function ParcelAddressDialog({ docNo, parcel, onSave, onBack }: {
  docNo: string; parcel: SharedParcel; onSave: (answer: ParcelAnswer) => void; onBack: () => void;
}) {
  const [picked, setPicked] = useState<ParcelAnswer | null>(null);
  const others = parcel.otherSos.join(', ');
  const options = [
    { value: 'keep' as const, title: "Keep the parcel's address", to: parcel.keep, warning: null },
    { value: 'move' as const, title: `Send it to the new address of ${docNo}`, to: parcel.move, warning: `The goods of ${others} go there too.` },
  ];
  return (
    <CenteredModal width="100%" onClose={onBack} title="Where should this parcel go?">
      <div className="space-y-3 text-[13px] leading-relaxed text-ink sm:w-[488px]">
        <div className="rounded-lg bg-bg px-3 py-2">
          <span className="font-mono font-semibold text-primary">{parcel.doNumber ?? 'This parcel'}</span> carries goods of <b>{docNo}</b> (this SO) and <b>{others}</b>. One parcel can only go to one address.
        </div>
        {options.map((o) => (
          <label key={o.value} className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 ${picked === o.value ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-surface'}`}>
            <input type="radio" name="parcel-address" className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-primary" checked={picked === o.value} onChange={() => setPicked(o.value)} />
            <span className="min-w-0">
              <b>{o.title}</b>
              <span className="block">{placeOf(o.to) || 'No address'}</span>
              <span className="block text-[12px] text-ink-muted">{joined([o.to.name, o.to.phone], ', ')}</span>
              {o.warning && <span className="mt-1 block text-[12px] font-semibold text-warning-text">{o.warning}</span>}
            </span>
          </label>
        ))}
        <div className="text-[12px] text-ink-muted">{docNo} gets its new address either way. Your choice is saved in the DO history.</div>
        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <button type="button" className={`${BTN} border border-border bg-surface text-ink`} onClick={onBack}>Back to editing</button>
          <button type="button" className={`${BTN} bg-primary text-white`} disabled={picked === null} onClick={() => picked && onSave(picked)}>Save</button>
        </div>
      </div>
    </CenteredModal>
  );
}

function ask(docNo: string, parcel: SharedParcel): Promise<ParcelAnswer | null> {
  const root = createRoot(document.createElement('div'));
  return new Promise((resolve) => {
    const done = (answer: ParcelAnswer | null) => { root.unmount(); resolve(answer); };
    root.render(<ParcelAddressDialog docNo={docNo} parcel={parcel} onSave={done} onBack={() => done(null)} />);
  });
}

/** Asks about each parcel of the refusal, one after the other. Null when staff go back to editing. */
export async function askParcelAddresses(refusal: { docNo: string; parcels: SharedParcel[] }): Promise<Record<string, ParcelAnswer> | null> {
  const answers: Record<string, ParcelAnswer> = {};
  for (const parcel of refusal.parcels) {
    const answer = await ask(refusal.docNo, parcel);
    if (answer === null) return null;
    answers[parcel.doId] = answer;
  }
  return answers;
}
