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
import { isClosed } from '../src/review/refusals';
import { MAX_REPEAT, occurrences } from '../src/review/stand-ins/repeat';
import projects from '../src/routes/projects';
import { askAssistant } from '../src/services/assistant';
import { detectFloorplanSize } from '../src/services/floorplanSize';
import { dispatchOne, enqueueEdit, enqueueSoCreate } from '../src/scm/lib/autocount-outbox';
import { resetWritebackFlagCache } from '../src/scm/lib/autocount-writeback-flag';
import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { vpAttendanceUrl } from '../src/scm/lib/venture-portal-attendance';
import { vpCatalogueUrl } from '../src/scm/lib/venture-portal-catalogue';
import { vpCommissionUrl } from '../src/scm/lib/venture-portal-commission';
import { vpRetailUrl } from '../src/scm/lib/venture-portal-retail';
import { extractPaymentHandler } from '../src/scm/routes/scan-payment';
import { distillAllSalespersonRules, normalizeSlip } from '../src/scm/routes/scan-so';
import { AC_URL, HUB_URL, PORTAL_URL, standInEnv, standingIn, useStandInStore } from '../src/review/stand-ins';
import { AI_ANSWERS, DEMO } from '../src/review/stand-ins/ai';
import { STAND_IN_SEED } from '../src/review/stand-ins/seed';
import type { Item, Store } from '../src/review/stand-ins/store';
import itSupport from '../src/routes/itSupport';
import meetings, { publicMeetings } from '../src/routes/meetings';
import { callAcRead } from '../src/services/autocount-host-read';
import { callAcService } from '../src/services/autocount-writeback';
import { fetchResendEmail } from '../src/lib/mail-threading';
import { callClaudeGrExtract } from '../src/scm/lib/grn-scan-extract';
import { callClaudePiExtract } from '../src/scm/lib/pi-scan-extract';
import { normalizeSheetRows, SHEET_READ_PROMPT } from '../src/scm/lib/stock-take-sheet';
import { askBoundaries } from '../src/scm/lib/scan-split';
import { normalizeDoc } from '../src/scm/routes/scan-lorry-invoice';

function memoryStore(): Store {
  const items: Array<Item & { kind: string; bytes: string | null }> = [];
  const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const seen = ({ id, company, data }: Item) => copy({ id, company, data });
  return {
    list: async (kind, owner) => items.filter((i) => i.kind === kind && (owner === null || i.data.owner === owner)).map(seen),
    get: async (kind, id) => {
      const item = items.find((i) => i.kind === kind && i.id === id);
      return item ? seen(item) : null;
    },
    add: async (kind, company, data, bytes) => {
      items.push({ id: items.length + 1, kind, company, data: copy(data), bytes });
      return items.length;
    },
    put: async (id, data) => {
      items.find((i) => i.id === id)!.data = copy(data);
    },
    bytes: async (id) => items.find((i) => i.id === id)?.bytes ?? null,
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
  app.route('/public', publicMeetings);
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

  test('a file keeps its bytes out of the listed rows', async () => {
    const store = memoryStore();
    useStandInStore(store);
    const me = screen(AINA);
    const id = (await me('POST', '/meet/meetings', { ...draft(1), roomId: null })).body.ids[0] as number;
    await me('POST', `/meet/meetings/${id}/files`, form({}, png));
    const [row] = await store.list('file', `meeting:${id}`);
    expect(Object.keys(row!.data).sort()).toEqual(['filename', 'mime', 'owner', 'size']);
    expect(await store.bytes(row!.id)).toEqual(expect.any(String));
    expect((await me('GET', `/meet/meetings/${id}`)).body.files).toHaveLength(1);
  });

  test('a repeating booking makes its entries, up to the cap, and changes go to one or to those that follow', async () => {
    const me = screen(AINA);
    const calendar = async () =>
      (await me('GET', '/meet/calendar?from=2030-01-01T00:00:00Z&to=2031-01-01T00:00:00Z')).body.meetings as any[];
    const weekly = { ...draft(0), roomId: null, repeat: 'weekly', repeatUntil: '2030-01-28' };
    const made = await me('POST', '/meet/meetings', weekly);
    expect(made).toMatchObject({ status: 201, body: { created: 4, skipped: 0 } });
    const [, second] = made.body.ids as number[];
    expect(new Set((await calendar()).map((m) => m.seriesId)).size).toBe(1);

    const moved = (await calendar()).find((m) => m.id === second);
    const later = { ...weekly, title: 'Moved', start: '2030-01-14T04:00:00.000Z', end: '2030-01-14T05:00:00.000Z', scope: 'following' };
    expect(moved.start).toBe('2030-01-14T02:00:00.000Z');
    expect((await me('PATCH', `/meet/meetings/${second}`, later)).body).toMatchObject({ changed: 3, skipped: 0 });
    expect((await calendar()).map((m) => [m.title, String(m.start).slice(0, 16)])).toEqual([
      ['Demo sync', '2030-01-07T02:00'], ['Moved', '2030-01-14T04:00'], ['Moved', '2030-01-21T04:00'], ['Moved', '2030-01-28T04:00'],
    ]);
    expect((await me('POST', `/meet/meetings/${second}/cancel`, { scope: 'one' })).status).toBe(200);
    expect(await calendar()).toHaveLength(3);
    expect((await me('POST', `/meet/meetings/${(await calendar())[1].id}/cancel`, { scope: 'following' })).status).toBe(200);
    expect(await calendar()).toHaveLength(1);

    const daily = await me('POST', '/meet/meetings', { ...weekly, repeat: 'daily', repeatUntil: '2031-01-01', start: '2030-03-01T02:00:00.000Z', end: '2030-03-01T03:00:00.000Z' });
    expect(daily.body.created).toBe(MAX_REPEAT);
    expect((await me('POST', '/meet/meetings', { ...weekly, repeatUntil: '' })).status).toBe(400);
  });

  test('a repeat leaves out the dates the room is taken', async () => {
    const me = screen(AINA);
    await me('POST', '/meet/meetings', { ...draft(7), start: '2030-01-08T02:00:00.000Z', end: '2030-01-08T03:00:00.000Z' });
    const made = await me('POST', '/meet/meetings', { ...draft(7), repeat: 'daily', repeatUntil: '2030-01-09' });
    expect(made.body).toMatchObject({ created: 2, skipped: 1 });
  });

  test('repeats follow the calendar in Malaysia', () => {
    const days = (from: string, repeat: string, until: string) =>
      occurrences(Date.parse(from), repeat, until).map((t) => new Date(t + 8 * 3_600_000).toISOString().slice(0, 10));
    expect(days('2030-01-04T01:00:00+08:00', 'weekdays', '2030-01-08')).toEqual(['2030-01-04', '2030-01-07', '2030-01-08']);
    expect(days('2030-01-31T09:00:00+08:00', 'monthly', '2030-05-31')).toEqual(['2030-01-31', '2030-03-31', '2030-05-31']);
    expect(days('2030-01-31T09:00:00+08:00', 'none', '2030-05-31')).toEqual(['2030-01-31']);
  });

  test('a room edit keeps the mark the seed looks for', async () => {
    const store = memoryStore();
    useStandInStore(store);
    const id = await store.add('room', '', { seed: 'room-1', name: 'Demo' }, null);
    await screen(AINA)('PATCH', `/meet/rooms/${id}`, { name: 'Renamed', days: [1], openFrom: 9, openTo: 18 });
    expect((await store.get('room', id))!.data).toMatchObject({ seed: 'room-1', name: 'Renamed' });
  });

  test('a booking link made in the copy takes a guest through to a booking and a cancel', async () => {
    const me = screen(AINA);
    const guest = screen({});
    await me('POST', '/meet/rooms', { name: 'Room', days: [0, 1, 2, 3, 4, 5, 6], openFrom: 9, openTo: 18, seats: 4 });
    await me('POST', '/meet/links', { name: 'Visit', until: null, hosts: [], audience: 'anyone' });
    const { code } = (await me('GET', '/meet/links')).body.links[0];
    expect(isClosed(`/api/public/meetings/links/${code}`)).toBe(false);

    const link = await guest('GET', `/public/links/${code}`);
    expect(link.body).toMatchObject({ link: { name: 'Visit', rooms: [{ name: 'Room', openFrom: 9 }] } });
    const roomId = link.body.link.rooms[0].id as number;
    const day = (await guest('GET', `/public/links/${code}/day?day=2030-01-07`)).body;
    expect(day).toMatchObject({ open: true, rooms: [{ id: roomId, closed: null, from: 540, to: 1080, busy: [] }] });

    const wish = { roomId, start: '2030-01-07T10:00:00+08:00', end: '2030-01-07T11:00:00+08:00', name: 'Demo Guest', title: 'Visit' };
    const booked = await guest('POST', `/public/links/${code}/book`, wish);
    expect(booked.status).toBe(201);
    const token = booked.body.token as string;
    expect(isClosed(`/api/public/meetings/bookings/${token}/cancel`)).toBe(false);
    expect((await guest('POST', `/public/links/${code}/book`, wish)).status).toBe(409);
    expect((await guest('GET', `/public/bookings/${token}`)).body.booking).toMatchObject({ title: 'Visit', room: { name: 'Room' }, cancelled: false });
    const seen = (await me('GET', '/meet/calendar?from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z')).body.meetings;
    expect(seen).toMatchObject([{ title: 'Visit' }]);
    expect(JSON.stringify(seen)).not.toContain(token);
    expect((await guest('POST', `/public/bookings/${token}/cancel`)).status).toBe(200);
    expect((await guest('GET', `/public/bookings/${token}`)).body.booking.cancelled).toBe(true);
    expect((await me('GET', '/meet/links')).body.links[0].booked).toBe(1);

    const { id } = (await me('GET', '/meet/links')).body.links[0];
    await me('PATCH', `/meet/links/${id}`, { active: false });
    expect((await guest('GET', `/public/links/${code}`)).status).toBe(404);
  });

  test('only a link or booking shaped like the copy\'s own is opened', () => {
    for (const path of ['links/abc-0123456789ab', 'links/demo-0123456789ab/other', 'bookings/abc', 'x']) {
      expect(isClosed(`/api/public/meetings/${path}`), path).toBe(true);
    }
    expect(isClosed('/api/public/meetings')).toBe(true);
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

  test('a created document keeps a key on each line, so a later edit and a delivery go through', async () => {
    resetWritebackFlagCache();
    const item = (id: string, code: string) => ({ id, doc_no: 'HC-SO-9', item_code: code, description: code, qty: 2, unit_price_sen: 100 });
    const sb = fakeSb({
      app_config: [{ key: 'scm.autocount_writeback', value: '1' }],
      autocount_outbox: [],
      mfg_sales_orders: [{ doc_no: 'HC-SO-9', company_id: 1, so_date: '2026-08-10', debtor_name: 'ACME', agent: 'KRIS', sales_location: 'KL WAREHOUSE', linked_ac_docno: null }],
      mfg_sales_order_items: [item('a', 'DEMO SKU A'), item('b', 'DEMO SKU B')],
    });
    const drain = async () => {
      const row = sb.tables.autocount_outbox!.at(-1)!;
      expect(await dispatchOne(env, sb as never, row as never)).toBe('sent');
      expect(row.last_error).toBeNull();
    };
    const keys = () => sb.tables.mfg_sales_order_items!.map((r) => r.linked_ac_dtlkey as number);

    expect((await enqueueSoCreate(sb as never, { companyId: 1, docNo: 'HC-SO-9' })).queued).toBe(true);
    await drain();
    const made = keys();
    expect(made.every((k) => k > 0)).toBe(true);
    expect(new Set(made).size).toBe(2);

    sb.tables.mfg_sales_order_items!.push(item('c', 'DEMO SKU C'));
    expect(await enqueueEdit(sb as never, { companyId: 1, docType: 'SO', docNo: 'HC-SO-9', newLineIds: ['c'] })).toBe(true);
    await drain();
    // Adding a line rebuilds the document in the book, so every line comes back with a new key.
    expect(keys().every((k) => k > 0 && !made.includes(k))).toBe(true);
    expect(new Set(keys()).size).toBe(3);

    const moved = await callAcService(env, 'so_to_do', { FromDocNo: 'DEMO-HC-SO-9', DocNo: 'HC-DO-9' });
    expect(moved.ok && moved.lines.map((l) => l.FromDocDtlKey)).toEqual(keys());
    const part = await callAcService(env, 'so_to_do', { FromDocNo: 'DEMO-HC-SO-9', DocNo: 'HC-DO-10', DtlKeys: [made[1]!] });
    expect(part.ok && part.lines).toMatchObject([{ FromDocDtlKey: made[1], ItemCode: expect.any(String) }]);
  });

  test('the Venture Portal address the copy is seeded with takes all four feeds', async () => {
    const seeded = /'vp\.url', '([^']+)'/.exec(STAND_IN_SEED.map((s) => s.sql).join('\n'))![1]!;
    expect(seeded.startsWith(PORTAL_URL)).toBe(true);
    for (const url of [seeded, vpCatalogueUrl(seeded), vpAttendanceUrl(seeded), vpCommissionUrl(seeded), vpRetailUrl(seeded)]) {
      expect(url).toBeTruthy();
      const res = await fetch(url!, { method: 'POST', body: '{}' });
      expect(await res.json()).toMatchObject({ ok: true, outcome: 'applied' });
    }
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

  const db = (first: unknown, all: unknown[]) => ({
    prepare: () => {
      const q = { bind: () => q, first: async () => first, all: async () => ({ results: all }), run: async () => ({ meta: {} }) };
      return q;
    },
  });

  test('a payment receipt fills the row through the real reader, and the row says it is a demo', async () => {
    const option = (category: string, value: string) => ({ id: value, category, value, label: value, sort_order: 1, active: true, company_id: 1 });
    const app = new Hono();
    app.use('*', async (c: any, next: any) => {
      c.set('supabase', fakeSb({ so_dropdown_options: [option('payment_method', 'Merchant'), option('payment_merchant', 'DEMOBANK')] }));
      c.set('user', { id: 'staff-1' });
      c.set('companyId', 1);
      await next();
    });
    app.post('/extract', extractPaymentHandler as never);
    const body = new FormData();
    body.append('file', png, png.name);
    const res = await app.request('/extract', { method: 'POST', body }, { ...env, DB: db(null, []) } as never, { waitUntil: () => {} } as never);
    const out = (await res.json()) as any;
    expect(out.data.warnings).toEqual([]);
    expect(out.data.extracted).toMatchObject({
      paymentMethodMatch: { value: 'Merchant' }, bankMatch: { value: 'DEMOBANK' },
      approvalCode: DEMO.toUpperCase(), amountRm: 100, paidAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  test('a floor plan gets no invented size', async () => {
    const at = {
      ...env,
      DB: db({ id: 1, size_sqm: null, booth_no: null }, [{ r2_key: 'k', file_name: 'plan.png', content_type: 'image/png' }]),
      POD_BUCKET: { get: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }) },
    };
    const read = await detectFloorplanSize(at as never, 1, { overwrite: true, userId: null });
    // The screen says it could not find a size, and nothing is written to the project.
    expect(read).toMatchObject({ ok: true, detected_sqm: null, applied: false });
  });

  test('the order slip reader keeps the label on what the screen shows', async () => {
    const slip = normalizeSlip(JSON.parse(await answerText(AI_ANSWERS.find((a) => a.kind === 'sales order slip')!.marker)) as never);
    expect(slip.customerName).toContain(DEMO);
    expect(JSON.stringify(slip.lines)).toContain(DEMO);
    expect(slip.phones).toEqual(['000-0000000']);
  });

  test('sales order learning stores a rule that says nothing was learnt', async () => {
    const sample = (n: number) => ({ id: `s${n}`, salesperson: 'Demo Rep', status: 'CONFIRMED', extracted: { customerName: 'A' }, corrected: { customerName: 'B' }, created_at: '2026-12-01', draft_baseline: {} });
    const sb = fakeSb({ so_scan_samples: [sample(1), sample(2), sample(3)], so_scan_rules: [] });
    const summary = await distillAllSalespersonRules(sb as never, key, 'Demo Company', usage);
    expect(summary).toMatchObject({ errors: 0 });
    const stored = sb.tables.so_scan_rules!.map((r) => String(r.rules));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.join()).toContain(DEMO);
  });

  test('the organiser schedule and the setup invoice screens show the label', async () => {
    const app = new Hono();
    app.use('*', async (c: any, next: any) => {
      c.set('user', AINA);
      c.set('companyCode', 'HOUZS');
      c.set('companyId', 1);
      await next();
    });
    app.route('/p', projects);
    for (const path of ['/p/schedule-reconcile/scan', '/p/setup-invoice/scan']) {
      const body = new FormData();
      body.append('file', png, png.name);
      const res = await app.request(path, { method: 'POST', body }, { ...env, DB: db(null, []) } as never, { waitUntil: () => {} } as never);
      expect([res.status, await res.text()]).toEqual([200, expect.stringContaining(DEMO)]);
    }
  });

  test('the assistant answers through its real router with the labelled sentence', async () => {
    expect((await askAssistant(env, 'Hello there')).answer).toContain(DEMO);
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
