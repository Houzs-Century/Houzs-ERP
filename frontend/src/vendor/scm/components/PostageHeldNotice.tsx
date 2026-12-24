import { useState } from 'react';
import { useIsMobile } from '../../../mobile/useIsMobile';
import { POSTAGE_HELD_INTRO, postageHeldText, waitingDoHref, type PostageHeld } from '../lib/postage-held';
import css from './PostageHeldNotice.module.css';

const FIRST = 2;

const WaitingDos = ({ held, phone }: { held: PostageHeld; phone: boolean }) => {
  const [all, setAll] = useState(false);
  const shown = all ? held.waitingDos : held.waitingDos.slice(0, FIRST);
  const more = held.waitingDos.length - FIRST;
  return (
    <span className={phone ? css.rows : css.links}>
      {shown.map((d) => (
        <a key={d.id} className={phone ? css.row : css.link} href={waitingDoHref(d.id, held.companyId)} target="_blank" rel="noopener noreferrer">
          {d.doNumber}
          {phone && <span className={css.open}>Open</span>}
        </a>
      ))}
      {more > 0 && (
        <button type="button" className={phone ? css.rowToggle : css.toggle} aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show less' : `Show ${more} more`}
        </button>
      )}
    </span>
  );
};

/** The body of the "goods set aside for postage" dialog. Owner 2026-12-24: one item as in
 *  design v1 (plain links on desktop, full-width rows on the phone), several as in design v2 A. */
export const PostageHeldNotice = ({ held, note }: { held: PostageHeld[]; note: string | null }) => {
  const phone = useIsMobile();
  const [only] = held;
  const last = note !== null && <span className={css.group}>{note}</span>;
  if (held.length === 1) return <>{postageHeldText(only)}<WaitingDos held={only} phone={phone} />{last}</>;
  return (
    <>
      {POSTAGE_HELD_INTRO}
      {held.map((h, i) => (
        <span key={i} className={css.group}>
          <span className={css.item}>{`${h.qty} ${h.item}`}</span>
          <WaitingDos held={h} phone={phone} />
        </span>
      ))}
      {last}
    </>
  );
};
