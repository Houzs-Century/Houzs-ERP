import { Hono } from 'hono';
import type { Env, Variables } from '../env';
import { allowedCompanyIds } from '../lib/companyScope';
import { supabaseAuth } from '../middleware/auth';
import { dbFor } from '../../services/threepl/db';
import { LINK_HOURS } from '../../services/threepl/credentials';
import { invitePerson, listPeople, newLink, setPersonStatus, threeplHead } from '../../services/threepl/logins';
import { sendThreeplLink, threeplSetupUrl, type MailResult } from '../../services/threepl/mail';

export const threeplLogins = new Hono<{ Bindings: Env; Variables: Variables }>();
threeplLogins.use('*', supabaseAuth);

const staffId = (u: unknown): string | null => {
  const id = (u as { id?: unknown } | null)?.id;
  return id == null ? null : String(id);
};

async function jsonBody(req: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const mailOut = (m: MailResult) => (m.status === 'sent' ? { mailed: true, mailReason: null } : { mailed: false, mailReason: m.reason });

threeplLogins.get('/:id', async (c) => {
  const db = dbFor(c.env);
  const head = await threeplHead(db, c.req.param('id'), allowedCompanyIds(c) ?? null);
  if (!head) return c.json({ error: '3PL company not found.' }, 404);
  return c.json({ threepl: { id: head.id, name: head.name, active: head.active }, people: await listPeople(db, head) });
});

threeplLogins.post('/:id/invite', async (c) => {
  const db = dbFor(c.env);
  const head = await threeplHead(db, c.req.param('id'), allowedCompanyIds(c) ?? null);
  if (!head) return c.json({ error: '3PL company not found.' }, 404);
  const b = await jsonBody(c.req);
  const out = await invitePerson(db, head, { name: b.name, email: b.email }, staffId(c.get('user')));
  if (!out.ok) return c.json({ error: out.error }, out.status);
  const mail = await sendThreeplLink(c.env, {
    to: out.person.email, name: out.person.name, threeplName: head.name, companyId: head.companyId,
    token: out.link.token, kind: 'invite', hours: LINK_HOURS,
  });
  return c.json({ person: out.person, expiresAt: out.link.expiresAt, setupUrl: await threeplSetupUrl(c.env, head.companyId, out.link.token), ...mailOut(mail) });
});

threeplLogins.post('/:id/people/:userId/link', async (c) => {
  const db = dbFor(c.env);
  const head = await threeplHead(db, c.req.param('id'), allowedCompanyIds(c) ?? null);
  if (!head) return c.json({ error: '3PL company not found.' }, 404);
  const out = await newLink(db, head, Number(c.req.param('userId')), staffId(c.get('user')));
  if (!out.ok) return c.json({ error: out.error }, out.status);
  const mail = await sendThreeplLink(c.env, {
    to: out.person.email, name: out.person.name, threeplName: head.name, companyId: head.companyId,
    token: out.link.token, kind: out.person.hasPassword ? 'reset' : 'invite', hours: LINK_HOURS,
  });
  /* A link for an account that already has a password goes to that person's email only. */
  const setupUrl = out.person.hasPassword ? undefined : await threeplSetupUrl(c.env, head.companyId, out.link.token);
  return c.json({ person: out.person, expiresAt: out.link.expiresAt, setupUrl, ...mailOut(mail) });
});

threeplLogins.post('/:id/people/:userId/status', async (c) => {
  const db = dbFor(c.env);
  const head = await threeplHead(db, c.req.param('id'), allowedCompanyIds(c) ?? null);
  if (!head) return c.json({ error: '3PL company not found.' }, 404);
  const b = await jsonBody(c.req);
  const out = await setPersonStatus(db, head, Number(c.req.param('userId')), b.status, staffId(c.get('user')));
  if (!out.ok) return c.json({ error: out.error }, out.status);
  return c.json({ person: out.person });
});
