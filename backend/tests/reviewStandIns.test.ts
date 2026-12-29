/* The store-review copy's stand-ins (src/review/stand-ins/). Each screen's calls are made through the real route
   or the real caller, on the app's guarded fetch with a wire that records: nothing may reach it. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { extractOneBill } from '../src/acc/bill-extract';
import { extractOneCreditNote } from '../src/acc/cn-extract';
import { translateAnnouncement } from '../src/lib/translate-announcement';
import { guardedFetch } from '../src/review/fetch-guard';
import { AC_URL, HUB_URL, PORTAL_URL, standInEnv, standingIn, useStandInStore } from '../src/review/stand-ins';
import { AI_ANSWERS, DEMO } from '../src/review/stand-ins/ai';
import { STAND_IN_SEED } from '../src/review/stand-ins/seed';
import type { Item, Store } from '../src/review/stand-ins/store';
import itSupport from '../src/routes/itSupport';
import meetings from '../src/routes/meetings';
import { callAcRead } from '../src/services/autocount-host-read';
import { callAcService } from '../src/services/autocount-writeback';
import { fetchResendEmail } from '../src/lib/mail-threading';
import { callClaudeGrExtract } from '../src/scm/lib/grn-scan-extract';
import { callClaudePiExtract } from '../src/scm/lib/pi-scan-extract';
import { normalizeSheetRows, SHEET_READ_PROMPT } from '../src/scm/lib/stock-take-sheet';
import { askBoundaries } from '../src/scm/lib/scan-split';
import { normalizeDoc } from '../src/scm/routes/scan-lorry-invoice';

function memoryStore(): Store {
  const items: Array<Item & { kind: string }> = [];
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  return {
    list: async (kind) => copy(items.filter((i) => i.kind === kind)),
    get: async (kind, id) => copy(items.find((i) => i.kind === kind && i.id === id) ?? null),
    add: async (kind, company, data) => {
      items.push({ id: items.length + 1, kind, company, data: copy(data) });
      return items.length;
    },
    put: async (id, data) => {
      items.find((i) => i.id === id)!.data = copy(data);
    },
  };
}

const env = standInEnv({} as never);
const realFetch = globalThis.fetch;
const wire = vi.fn(async () => new Response('left the Worker'));

beforeAll(() => {
  globalThis.fetch = standingIn(guardedFetch(wire as unknown as typeof fetch, () => null));
});
beforeEach(() => useStandInStore(memoryStore()));
afterAll(() => {
  expect(wire).not.toHaveBeenCalled();
  globalThis.fetch = realFetch;
  useStandInStore(null);
});

const AINA = { id: 42, email: 'Aina@Demo.invalid', name: 'Aina', permissions_set: new Set(['*']) };
const BEN = { id: 43, email: 'ben@demo.invalid', name: 'Ben', permissions_set: new Set<string>() };

function screen(user: object, company = 'HOUZS') {
  const app = new Hono();
  app.use('*', async (c: any, next: any) => {
    c.set('user', user);
    c.set('companyCode', company);
    await next();
  });
  app.route('/it', itSupport);
  app.route('/meet', meetings);
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as never;
  const call = async (method: string, path: string, body?: object | FormData) => {
    const form = body instanceof FormData;
    const res = await app.request(
      path,
      { method, body: body ? (form ? body : JSON.stringify(body)) : undefined, headers: body && !form ? { 'content-type': 'application/json' } : {} },
      env,
      ctx,
    );
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: (type.includes('json') ? await res.json() : await res.text()) as any };
  };
  return call;
}

const form = (fields: Record<string, string>, file?: File) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (file) f.append('files', file, file.name);
  return f;
};
const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'shot.png', { type: 'image/png' });

describe('IT Support', () => {
  test('report, list, open, reply and read the attachment back', async () => {
    const me = screen(AINA);
    expect((await me('GET', '/it/status')).body).toEqual({ connected: true });
    const sent = await me('POST', '/it/tickets', form({ title: 'Cannot save', type: 'bug', priority: 'high' }, png));
    expect(sent).toMatchObject({ status: 201, body: { code: expect.stringMatching(/^DEMO-\d+$/) } });
    const code = sent.body.code as string;
    expect((await me('GET', '/it/tickets')).body.tickets).toMatchObject([{ code, title: 'Cannot save', status: 'open' }]);
    expect((await me('GET', '/it/unread-count')).body).toEqual({ count: 0 });
    expect((await me('POST', `/it/tickets/${code}/replies`, form({ body: 'still happening' }))).status).toBeLessThan(300);
    const open = await me('GET', `/it/tickets/${code}`);
    expect(open.body.events.map((e: any) => e.kind)).toEqual(['created', 'comment']);
    const file = open.body.events[0].attachments[0];
    expect((await me('GET', `/it/attachments/${file.id}`)).status).toBe(200);
    expect((await me('POST', `/it/tickets/${code}/confirm`)).status).toBe(409);
  });

  test('another person, or the other company, sees none of it', async () => {
    const sent = await screen(AINA)('POST', '/it/tickets', form({ title: 'Mine' }, png));
    for (const other of [screen(BEN), screen(AINA, '2990')]) {
      expect((await other('GET', '/it/tickets')).body.tickets).toEqual([]);
      expect((await other('GET', `/it/tickets/${sent.body.code}`)).status).toBe(404);
      expect((await other('GET', '/it/attachments/2')).status).toBe(404);
    }
  });

  test('asking for the account to be removed is recorded once', async () => {
    const me = screen(AINA);
    expect((await me('GET', '/it/account-removal')).body).toEqual({ sentAt: null });
    const first = await me('POST', '/it/account-removal');
    expect(first.status).toBe(201);
    expect((await me('GET', '/it/account-removal')).body.sentAt).toEqual(expect.any(String));
    await me('POST', '/it/account-removal');
    expect((await me('GET', '/it/tickets')).body.tickets).toHaveLength(1);
  });
});

describe('Meetings', () => {
  const start = '2030-01-07T02:00:00.000Z';
  const draft = (roomId: number) => ({
    title: 'Demo sync', start, end: '2030-01-07T03:00:00.000Z', roomId, organizer: 'aina@demo.invalid',
    attendees: [], videoType: 'none', videoUrl: '', notes: '', guestEmails: [], reminders: [], repeat: 'none',
  });

  test('rooms, booking, calendar, detail, files, changes and the log', async () => {
    const me = screen(AINA);
    const room = { name: 'Room', location: 'Demo', floor: '1', seats: 4, equipment: [], days: [1], openFrom: 9, openTo: 18 };
    expect((await me('POST', '/meet/rooms', room)).status).toBe(201);
    const boot = await me('GET', '/meet/bootstrap');
    expect(boot.body).toMatchObject({ me: 'aina@demo.invalid', canManage: true, rooms: [{ name: 'Room', open_from: 9 }] });
    const roomId = boot.body.rooms[0].id as number;
    expect((await me('PATCH', `/meet/rooms/${roomId}`, { ...room, seats: 6 })).status).toBe(200);

    const made = await me('POST', '/meet/meetings', draft(roomId));
    expect(made).toMatchObject({ status: 201, body: { created: 1, meetError: null } });
    const id = made.body.ids[0] as number;
    const clash = await me('POST', '/meet/meetings', draft(roomId));
    expect(clash).toMatchObject({ status: 409, body: { conflict: { people: [] } } });
    const range = 'from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z';
    expect((await me('GET', `/meet/calendar?${range}`)).body.meetings).toMatchObject([{ id, title: 'Demo sync' }]);
    expect((await me('GET', '/meet/mine')).body).toMatchObject({ meetings: [{ id }], notifications: [] });
    expect((await me('GET', '/meet/unread-count')).body).toEqual({ count: 0 });
    expect((await me('POST', '/meet/notifications/read')).status).toBe(200);
    expect((await me('POST', `/meet/meetings/${id}/files`, form({}, png))).status).toBeLessThan(300);
    const detail = await me('GET', `/meet/meetings/${id}`);
    expect(detail.body).toMatchObject({ meeting: { id }, files: [{ file_name: 'shot.png' }], history: [{ text: 'Booked Demo sync' }] });
    expect((await me('GET', `/meet/meetings/${id}/files/${detail.body.files[0].id}`)).status).toBe(200);
    expect((await me('PATCH', `/meet/meetings/${id}`, { ...draft(roomId), title: 'Moved' })).body).toMatchObject({ changed: 1 });
    for (const act of ['start', 'end', 'cancel']) expect((await me('POST', `/meet/meetings/${id}/${act}`, {})).status).toBe(200);
    expect((await me('GET', `/meet/calendar?${range}`)).body.meetings).toEqual([]);
    expect((await me('GET', '/meet/log')).body.log.length).toBeGreaterThan(3);
  });

  test('booking links are made and switched off', async () => {
    const me = screen(AINA);
    expect((await me('POST', '/meet/links', { name: 'Visit', until: null, hosts: [], audience: 'anyone' })).status).toBe(201);
    const links = await me('GET', '/meet/links');
    expect(links.body).toMatchObject({ links: [{ name: 'Visit', active: true }], nextCursor: null });
    await me('PATCH', `/meet/links/${links.body.links[0].id}`, { active: false });
    expect((await me('GET', '/meet/links')).body.links[0].active).toBe(false);
  });

  test('someone without the permission, and not the organiser, is refused as on the live system', async () => {
    const made = await screen(AINA)('POST', '/meet/meetings', { ...draft(1), roomId: null });
    const ben = screen(BEN);
    expect((await ben('POST', '/meet/rooms', { name: 'x' })).status).toBe(403);
    expect((await ben('GET', '/meet/log')).status).toBe(403);
    expect((await ben('POST', `/meet/meetings/${made.body.ids[0]}/cancel`, {})).status).toBe(403);
  });
});

describe('mail, the account book and the Venture Portal', () => {
  test('a mail is accepted and reads as delivered', async () => {
    const res = await fetch('https://api.resend.com/emails', { method: 'POST', body: '{}' });
    const { id } = (await res.json()) as { id: string };
    expect(res.status).toBe(200);
    expect(await fetchResendEmail(env, id)).toEqual({ messageId: `<${id}@review.invalid>`, lastEvent: 'delivered' });
  });

  test('a document is accepted into the account book; a read says there is none', async () => {
    expect(env.AC_SYNC_URL).toBe(AC_URL);
    expect(await callAcService(env, 'create_so', { DocNo: 'DEMO-SO-9' })).toMatchObject({ ok: true, docNo: 'DEMO-DEMO-SO-9' });
    expect(await callAcService(env, 'health', {})).toMatchObject({ ok: true });
    expect(await callAcRead(env, 'doc_read', {})).toMatchObject({ ok: false });
  });

  test('the portal says it applied the order', async () => {
    const res = await fetch(`${PORTAL_URL}/api/sync/sales-order`, { method: 'POST', body: '{}' });
    expect(await res.json()).toMatchObject({ ok: true, outcome: 'applied' });
  });

  test('any other address still goes to the guard', async () => {
    await expect(fetch('https://example.com/')).rejects.toThrow('outside call refused');
    await expect(fetch('https://api.resend.com.example.com/emails')).rejects.toThrow('outside call refused');
    expect(env.IT_HUB_URL).toBe(HUB_URL);
  });
});

describe('the AI answers', () => {
  const key = env.ANTHROPIC_API_KEY!;
  const files = [{ mime: 'image/jpeg', dataBase64: 'AA==' }];
  const usage = { env: {} as never, feature: 'test', model: 'm', companyId: null, userId: null, waitUntil: null };
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const appSource = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && !f.startsWith('review'))
    .map((f) => readFileSync(`${src}/${f}`, 'utf8'))
    .join('\n');
  const answerText = async (prompt: string) => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }] }),
    });
    return ((await res.json()) as { content: { text: string }[] }).content[0]!.text;
  };

  test.each(AI_ANSWERS.map((a) => [a.kind, a.marker]))('%s is matched by words the app still sends', (_kind, marker) => {
    expect(appSource).toContain(marker);
  });

  test('the real readers understand them, and each says it is a demo', async () => {
    const gr = await callClaudeGrExtract(key, [], '', usage);
    expect(gr.parsed?.supplierName).toContain(DEMO);
    const pi = await callClaudePiExtract(key, [], '', usage);
    expect(pi.parsed?.supplierName).toContain(DEMO);
    const bill = await extractOneBill(key, files, null);
    expect(bill.ok && bill.extraction.vendorName).toContain(DEMO);
    const cn = await extractOneCreditNote(key, files, null);
    expect(JSON.stringify(cn)).toContain(DEMO);
    const told = await translateAnnouncement({ title: 'Notice', body: 'Office closed', apiKey: key, usage: null });
    expect(told?.ms).toEqual({ title: `[${DEMO}] Notice`, body: 'Office closed' });
    expect(await askBoundaries(key, new ArrayBuffer(1), usage)).toEqual({ chunks: [] });
    expect(normalizeSheetRows(JSON.parse(await answerText(SHEET_READ_PROMPT)))).toHaveLength(1);
    const workshop = normalizeDoc(JSON.parse(await answerText('workshop documents for a lorry fleet')));
    expect(workshop.lines[0]!.description).toContain(DEMO);
  });

  test('a free question gets a labelled sentence, not invented figures', async () => {
    expect(await answerText('How much did we sell?')).toContain(DEMO);
  });
});

describe('only the review copy has them', () => {
  test('nothing outside src/review imports from it', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const importers = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !f.replace(/\\/g, '/').startsWith('review/'))
      .filter((f) => /(from\s+|import\(\s*)['"][^'"]*\/review\//.test(readFileSync(`${src}/${f}`, 'utf8')));
    expect(importers).toEqual([]);
  });

  test('the app is served with the stand-ins\' settings, on the copy\'s own database', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const { reviewHandler } = await import('../src/review/handler');
    const ref = 'abcdefghij0123456789';
    const bound = Object.fromEntries(['SESSION_CACHE', 'POD_BUCKET', 'SO_ITEM_PHOTOS', 'PUBLIC_ASSETS', 'SLIPS', 'SESSION_SIGNING_KEY', 'TOTP_ENCRYPTION_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].map((n) => [n, 'x']));
    const settings = { ...bound, HYPERDRIVE: { connectionString: 'postgres://review' }, SUPABASE_URL: `https://${ref}.supabase.co`, REVIEW_PROJECT_REF: ref, PUBLIC_APP_URL: 'https://erp.example.test', STORE_REVIEW_COPY_EMAIL: 'reviewer@example.test', IT_HUB_URL: 'https://live.example.test', RESEND_API_KEY: 'live' };
    const handle = reviewHandler(
      { fetch: (_r, given) => (seen.push(given as never), new Response('ok')) },
      async () => ({ account: { id: 1, roleId: 1, positionId: 1, departmentId: 1 }, problems: [] }),
    );
    expect((await handle(new Request('https://erp.example.test/api/x'), settings as never, {} as never)).status).toBe(200);
    expect(seen[0]).toMatchObject({ IT_HUB_URL: HUB_URL, RESEND_API_KEY: env.RESEND_API_KEY, AC_SYNC_URL: AC_URL });
  });

  test('the seed rows are each safe to run again and hold no real address', () => {
    for (const { sql } of STAND_IN_SEED) {
      expect(sql).toMatch(/ON CONFLICT|WHERE NOT EXISTS|IF NOT EXISTS/);
      for (const [, domain] of sql.matchAll(/[\w.]+@([\w.-]+)/g)) expect(domain!.endsWith('.invalid')).toBe(true);
    }
  });
});
