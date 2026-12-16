import type { BlockerLink } from '../lib/save-blocker';

const linkStyle = { color: 'var(--c-orange)', fontWeight: 600, textDecoration: 'underline' } as const;

/** Links to the records that blocked a save. They open in a new tab, so staged
 *  edits on this page stay put; nothing navigates on its own. */
export const BlockerLinks = ({ links }: { links: BlockerLink[] }) => (
  links.length === 0 ? null : (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 4 }}>
      {links.map((l) => (
        <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" style={linkStyle}>{l.label}</a>
      ))}
    </span>
  )
);

/** A failure message followed by its links, for a notify body. */
export const MessageWithLinks = ({ message, links }: { message: string; links: BlockerLink[] }) => (
  <>
    {message}
    <BlockerLinks links={links} />
  </>
);
