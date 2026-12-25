import type { BlockerLink, FailureGroup } from '../lib/save-blocker';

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

const MAX_GROUPS = 5;
const MAX_SKUS = 10;

/** The bulk-save failures, one explanation per cause, each with its SKUs and links. */
export const FailureGroups = ({ groups }: { groups: FailureGroup[] }) => {
  const hidden = groups.slice(MAX_GROUPS).reduce((n, g) => n + g.skus.length, 0);
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {groups.slice(0, MAX_GROUPS).map((g) => (
        <span key={`${g.text}|${g.skus.map((k) => k.code).join(',')}`} style={{ display: 'block' }}>
          {g.skus.length === 1
            ? `· ${g.skus[0].code}: ${g.text}`
            : (
              <>
                {g.text}
                <span style={{ display: 'block', marginTop: 4 }}>
                  {g.skus.slice(0, MAX_SKUS).map((k) => `· ${k.code}${k.newCode ? ` -> ${k.newCode}` : ''}`).join('\n')}
                  {g.skus.length > MAX_SKUS ? `\n· and ${g.skus.length - MAX_SKUS} more` : ''}
                </span>
              </>
            )}
          <BlockerLinks links={g.links} />
        </span>
      ))}
      {hidden > 0 && <span>{`${hidden} more not saved for other reasons.`}</span>}
    </span>
  );
};
