import { useState } from 'react';
import { useIsMobile } from '../../../mobile/useIsMobile';
import { postageHeldText, waitingDoHref, type PostageHeld } from '../lib/postage-held';
import css from './PostageHeldNotice.module.css';

const FIRST = 2;

/** The body of the "goods set aside for postage" dialog. Owner 2026-12-24, design v1:
 *  plain links on desktop (A), full-width rows on the phone (B). */
export const PostageHeldNotice = ({ held }: { held: PostageHeld }) => {
  const phone = useIsMobile();
  const [all, setAll] = useState(false);
  const shown = all ? held.waitingDos : held.waitingDos.slice(0, FIRST);
  const more = held.waitingDos.length - FIRST;
  return (
    <>
      {postageHeldText(held)}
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
    </>
  );
};
