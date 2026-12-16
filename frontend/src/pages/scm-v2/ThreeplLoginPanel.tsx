import { useState } from 'react';
import { Button } from '@2990s/design-system';
import { KeyRound, Mail, Plus, Copy } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { writeFailedAs } from '../../vendor/scm/lib/mutation-error';

export interface ThreeplPerson {
  id: number;
  name: string;
  email: string;
  status: 'active' | 'disabled';
  hasPassword: boolean;
  lastLoginAt: string | null;
}

type LinkOut = { person: ThreeplPerson; expiresAt: string; setupUrl: string; mailed: boolean; mailReason: string | null };

const INPUT = 'h-9 w-full rounded-md border border-border bg-surface px-3 text-[12.5px] text-ink outline-none placeholder:text-ink-muted focus:border-primary';
const ICON = { size: 13, strokeWidth: 2 } as const;

const when = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toLocaleString('en-MY', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
};

/** Who can sign in at /3pl for this 3PL company: invite, new link, disable or enable. */
export function ThreeplLoginPanel({ threeplId, threeplName, defaultName, defaultEmail }: {
  threeplId: string; threeplName: string; defaultName: string | null; defaultEmail: string | null;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const key = ['threepl-logins', threeplId] as const;
  const login = useQuery({
    queryKey: key,
    queryFn: () => authedFetch<{ people: ThreeplPerson[] }>(`/threepl-logins/${threeplId}`),
  });
  const done = () => qc.invalidateQueries({ queryKey: key });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [link, setLink] = useState<LinkOut | null>(null);
  const [copied, setCopied] = useState(false);

  const invite = useMutation({
    mutationFn: () => authedFetch<LinkOut>(`/threepl-logins/${threeplId}/invite`, { method: 'POST', body: JSON.stringify({ name, email }) }),
    onSuccess: (out) => { setLink(out); setCopied(false); setAdding(false); setName(''); setEmail(''); void done(); },
    onError: writeFailedAs('The person was not invited'),
  });
  const newLink = useMutation({
    mutationFn: (p: ThreeplPerson) => authedFetch<LinkOut>(`/threepl-logins/${threeplId}/people/${p.id}/link`, { method: 'POST', body: '{}' }),
    onSuccess: (out) => { setLink(out); setCopied(false); void done(); },
    onError: writeFailedAs('The link was not made'),
  });
  const status = useMutation({
    mutationFn: (v: { p: ThreeplPerson; status: 'active' | 'disabled' }) =>
      authedFetch<{ person: ThreeplPerson }>(`/threepl-logins/${threeplId}/people/${v.p.id}/status`, { method: 'POST', body: JSON.stringify({ status: v.status }) }),
    onSuccess: () => { void done(); },
    onError: writeFailedAs('The person was not updated'),
  });
  const busy = invite.isPending || newLink.isPending || status.isPending;

  const askLink = async (p: ThreeplPerson) => {
    if (p.hasPassword && !(await confirm({
      title: `New password link for ${p.name}?`,
      body: 'Their current password keeps working until they use the link. Using it signs them out everywhere.',
      confirmLabel: 'Send link',
    }))) return;
    newLink.mutate(p);
  };
  const toggle = async (p: ThreeplPerson) => {
    const disabling = p.status === 'active';
    if (disabling && !(await confirm({
      title: `Disable ${p.name}?`,
      body: 'They are signed out at once and cannot sign in until enabled again.',
      confirmLabel: 'Disable',
      danger: true,
    }))) return;
    status.mutate({ p, status: disabling ? 'disabled' : 'active' });
  };
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.setupUrl); setCopied(true); } catch { setCopied(false); }
  };

  if (login.isError) return null;
  const people = login.data?.people ?? [];

  return (
    <div className="mt-4 rounded-lg border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-4 py-2.5">
        <div>
          <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-muted">Login for this 3PL</div>
          <div className="text-[11.5px] text-ink-secondary">They sign in at erp.houzscentury.com/3pl and see only the deliveries on this company&apos;s own lorries, drivers and helpers.</div>
        </div>
        {!adding && (
          <Button variant="secondary" size="sm" onClick={() => {
            const fresh = !people.some((p) => p.email.toLowerCase() === (defaultEmail ?? '').trim().toLowerCase());
            setName(fresh ? defaultName ?? '' : ''); setEmail(fresh ? defaultEmail ?? '' : ''); setAdding(true);
          }}><Plus {...ICON} /><span>Invite person</span></Button>
        )}
      </div>
      <div className="space-y-3 px-4 py-3">
        {link && (
          <div role="status" className="rounded-md border border-border bg-bg px-3 py-2 text-[12.5px]">
            <div className="font-semibold text-ink">
              {link.mailed ? `Link emailed to ${link.person.email}.` : `The email did not go out: ${link.mailReason ?? 'unknown reason'}. Copy the link and send it yourself.`}
            </div>
            <div className="mt-1 text-ink-secondary">It works once, until {when(link.expiresAt)}.</div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => void copy()}><Copy {...ICON} /><span>{copied ? 'Copied' : 'Copy link'}</span></Button>
              <Button variant="ghost" size="sm" onClick={() => setLink(null)}><span>Done</span></Button>
            </div>
          </div>
        )}
        {adding && (
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <label className="block"><span className="mb-1 block text-[12px] font-semibold text-ink">Name</span><input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label className="block"><span className="mb-1 block text-[12px] font-semibold text-ink">Email</span><input className={INPUT} type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></label>
            <div className="flex gap-2">
              <Button variant="primary" size="sm" onClick={() => invite.mutate()} disabled={busy || !name.trim() || !email.trim()}><Mail {...ICON} /><span>{invite.isPending ? 'Sending' : 'Send invite'}</span></Button>
              <Button variant="ghost" size="sm" onClick={() => setAdding(false)}><span>Cancel</span></Button>
            </div>
          </div>
        )}
        {login.isLoading ? (
          <div className="text-[12.5px] text-ink-muted">Loading</div>
        ) : people.length === 0 ? (
          !adding && <div className="text-[12.5px] text-ink-muted">Nobody from {threeplName} can sign in yet.</div>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-[12.5px]">
                <span className="font-semibold text-ink">{p.name}</span>
                <span className="text-ink-secondary">{p.email}</span>
                <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${p.status === 'disabled' ? 'bg-bg text-ink-muted' : p.hasPassword ? 'bg-synced/15 text-synced' : 'bg-warning-bg text-warning-text'}`}>
                  {p.status === 'disabled' ? 'Disabled' : p.hasPassword ? (p.lastLoginAt ? `Signed in ${when(p.lastLoginAt)}` : 'Password set') : 'Waiting for them to choose a password'}
                </span>
                <span className="flex-1" />
                {p.status === 'active' && (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => void askLink(p)}><KeyRound {...ICON} /><span>{p.hasPassword ? 'New password link' : 'New link'}</span></Button>
                )}
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggle(p)}>
                  <span className={p.status === 'active' ? 'text-err' : ''}>{p.status === 'active' ? 'Disable' : 'Enable'}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
