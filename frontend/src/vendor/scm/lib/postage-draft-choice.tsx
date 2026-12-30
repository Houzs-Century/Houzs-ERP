import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CenteredModal } from '../components/Modal';
import { fmtDate } from '../../shared/format';
import { waitingDoHref } from './postage-held';

/** One postage DO of the server's 409 `on_postage_draft` (backend scm/lib/postage-draft-choice.ts). */
export type PostageDraft = {
  doId: string; doNumber: string; createdAt: string | null; waiting: boolean;
  goods: { name: string; qty: number }[]; goodsLeft: boolean; otherSos: string[];
};
export type PostageDraftAnswer = 'keep' | 'cancel';
type Refusal = { companyId: number | null; otherGoods: boolean; canGoOn: boolean };
type Asked = Refusal & { postageDo: PostageDraft };

const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-md px-4 text-[13px] font-semibold disabled:opacity-50 sm:min-h-[40px]';
const PLAIN = `${BTN} border border-border bg-surface text-ink`;
const MAIN = `${BTN} bg-primary text-white`;

/** Asks what happens to goods that are already on a postage DO. Desktop and phone (a bottom sheet there). */
export function PostageDraftDialog({ postageDo, companyId, otherGoods, canGoOn, onAnswer, onBack }: Asked & { onAnswer: (answer: PostageDraftAnswer) => void; onBack: () => void }) {
  const [picked, setPicked] = useState<PostageDraftAnswer | null>(null);
  const { doId, doNumber, createdAt, waiting, goods, goodsLeft, otherSos } = postageDo;
  const options = [
    {
      value: 'keep' as const, title: 'Keep the postage DO', warning: null,
      text: `These goods go by SPX as planned. No lorry DO is created for them.${otherGoods ? ' Your other goods still go on the new lorry DO.' : ''}`,
    },
    {
      value: 'cancel' as const, title: 'Cancel the postage DO and send by lorry',
      text: `${doNumber} is cancelled, then the lorry DO is created with all the goods you picked.`,
      warning: goodsLeft ? `${doNumber} also carries other goods${otherSos.length > 0 ? ` of ${otherSos.join(', ')}` : ''}. They need a new postage DO.` : null,
    },
  ];
  return (
    <CenteredModal width="100%" onClose={onBack} title={waiting ? 'These goods are being booked with SPX' : 'These goods already have a postage DO'}>
      <div className="space-y-3 text-[13px] leading-relaxed text-ink sm:w-[488px]">
        <div className="rounded-lg bg-bg px-3 py-2">
          <span className="font-mono font-semibold text-primary">{doNumber}</span> (postage, draft{createdAt ? `, created ${fmtDate(createdAt)}` : ''}) has:
          <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5">
            {goods.map((g, i) => <li key={i}>{g.qty} x {g.name}</li>)}
          </ul>
        </div>
        {waiting ? (
          <p>They cannot go on a lorry DO now. To send them by lorry, wait for the SPX answer, then cancel the SPX order on Courier Shipment.</p>
        ) : options.map((o) => (
          <label key={o.value} className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-3 ${picked === o.value ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border bg-surface'}`}>
            <input type="radio" name="postage-draft" className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-primary" checked={picked === o.value} onChange={() => setPicked(o.value)} />
            <span className="min-w-0">
              <b>{o.title}</b>
              <span className="block">{o.text}</span>
              {o.warning && <span className="mt-1 block text-[12px] font-semibold text-warning-text">{o.warning}</span>}
            </span>
          </label>
        ))}
        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <button type="button" className={PLAIN} onClick={onBack}>Back</button>
          {waiting ? (
            <>
              <a className={canGoOn ? PLAIN : MAIN} href={waitingDoHref(doId, companyId)} target="_blank" rel="noopener noreferrer">Open {doNumber}</a>
              {canGoOn && <button type="button" className={MAIN} onClick={() => onAnswer('keep')}>Convert the other goods</button>}
            </>
          ) : (
            <button type="button" className={MAIN} disabled={picked === null} onClick={() => picked && onAnswer(picked)}>Continue</button>
          )}
        </div>
      </div>
    </CenteredModal>
  );
}

function ask(asked: Asked): Promise<PostageDraftAnswer | null> {
  const root = createRoot(document.createElement('div'));
  return new Promise((resolve) => {
    const done = (answer: PostageDraftAnswer | null) => { root.unmount(); resolve(answer); };
    root.render(<PostageDraftDialog {...asked} onAnswer={done} onBack={() => done(null)} />);
  });
}

let last: Promise<unknown> = Promise.resolve();

/**
 * Asks about each postage DO of the refusal, one after the other. Null when staff go back. Delivery Planning converts
 * several SOs at once, so a second question waits until the first is answered. `otherGoods`: goods are left for the lorry
 * when all these DOs are kept; `canGoOn`: goods are left when every DO that can be cancelled is cancelled.
 */
export function askPostageDrafts({ dos, ...refusal }: Refusal & { dos: PostageDraft[] }): Promise<Record<string, PostageDraftAnswer> | null> {
  const run = async () => {
    const answers: Record<string, PostageDraftAnswer> = {};
    for (const postageDo of dos) {
      const answer = await ask({ postageDo, ...refusal });
      if (answer === null) return null;
      answers[postageDo.doId] = answer;
    }
    return answers;
  };
  const mine = last.then(run);
  last = mine.catch(() => null);
  return mine;
}
