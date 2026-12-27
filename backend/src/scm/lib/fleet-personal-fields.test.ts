import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb } from './fake-postgrest';
import { SCM_SYSTEM_STAFF_ID, supabaseAuth } from '../middleware/auth';
import { scmAreaGuard, scmAreaWritable } from '../middleware/area-guard';
import { drivers } from '../routes/drivers';
import { helpers } from '../routes/helpers';
import { threeplCompanies } from '../routes/threepl-companies';

const AREA = 'scm.transportation.drivers';

const person = (id: string, userId: number) => ({
  id,
  user_id: userId,
  driver_code: `DRV-${id}`,
  helper_code: `HLP-${id}`,
  name: `Crew ${id}`,
  phone: '+60100000000',
  contact: '+60100000000',
  ic_number: `IC-${id}`,
  license_no: `LIC-${id}`,
  license_expiry: '2030-01-01',
  address: `Address ${id}`,
  emergency_contact_name: `Contact ${id}`,
  emergency_contact_phone: '+60100000001',
  active: true,
  company_id: 1,
  threepl_company_id: 'carrier-1',
});

type Caller = NonNullable<Variables['houzsUser']>;

const caller = (level: 'view' | 'edit', over: Partial<Caller> = {}): Caller => ({
  id: 7,
  permissions: ['scm.access'],
  permissions_set: new Set(['scm.access']),
  page_access: { [AREA]: level },
  scm_l2_configured: true,
  scm_finance_configured: false,
  ...over,
});

const OUTSOURCE = { position_name: 'Outsource Transporter' } as const;

function harness(who: Caller) {
  const sb = fakeSb({
    drivers: [person('a', 7), person('b', 8)],
    helpers: [person('c', 7), person('d', 9)],
    lorries: [],
    threepl_companies: [{ id: 'carrier-1', company_id: 1, name: 'Carrier' }],
  });
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('user', { id: SCM_SYSTEM_STAFF_ID } as unknown as Variables['user']);
    c.set('houzsUser', who);
    await next();
  });
  app.route('/drivers', drivers);
  app.route('/helpers', helpers);
  app.route('/threepl-companies', threeplCompanies);
  const rows = async (path: string, key: 'drivers' | 'helpers') => {
    const res = await app.request(path, {}, {} as Env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, Array<Record<string, unknown>>>;
    return new Map(body[key]!.map((r) => [String(r.id), r]));
  };
  return { rows, app, sb };
}

const DRIVER_FIELDS = ['ic_number', 'license_no', 'license_expiry', 'address', 'emergency_contact_name', 'emergency_contact_phone'];

const ROUTES = [
  { path: '/drivers', key: 'drivers', own: 'a', other: 'b', fields: DRIVER_FIELDS },
  { path: '/helpers', key: 'helpers', own: 'c', other: 'd', fields: ['ic_number'] },
  { path: '/threepl-companies/carrier-1/fleet', key: 'drivers', own: 'a', other: 'b', fields: ['ic_number'] },
  { path: '/threepl-companies/carrier-1/fleet', key: 'helpers', own: 'c', other: 'd', fields: ['ic_number'] },
] as const;

const LIMITED: Array<[string, Caller]> = [
  ['may only view the area', caller('view')],
  ['sees only their own jobs', caller('view', OUTSOURCE)],
  ['sees only their own jobs even with edit', caller('edit', OUTSOURCE)],
  ['has no page-access map', { id: 7 }],
];

describe.each(ROUTES)('GET $path ($key)', ({ path, key, own, other, fields }) => {
  it.each(LIMITED)('a caller who %s reads personal fields on their own row only', async (_why, who) => {
    const rows = await harness(who).rows(path, key);
    for (const field of fields) {
      expect(rows.get(own)![field]).toBeTruthy();
      expect(rows.get(other)![field]).toBeNull();
    }
    expect(rows.get(own)!.personal_hidden).toBeUndefined();
    expect(rows.get(other)!.personal_hidden).toBe(true);
    expect(rows.get(other)!.name).toBe(`Crew ${other}`);
  });

  it.each<[string, Caller]>([
    ['edit on the area', caller('edit')],
    ['the wildcard', { id: 7, permissions: ['*'] }],
    ['a full position the area matrix does not decide', caller('view', { scm_l2_configured: false })],
  ])('a maintainer with %s reads every row', async (_why, who) => {
    const rows = await harness(who).rows(path, key);
    for (const field of fields) expect(rows.get(other)![field]).toBeTruthy();
    expect(rows.get(other)!.personal_hidden).toBeUndefined();
  });
});

const WRITES = [
  { path: '/drivers', key: 'driver', table: 'drivers', other: 'b' },
  { path: '/helpers', key: 'helper', table: 'helpers', other: 'd' },
] as const;

const send = (app: ReturnType<typeof harness>['app'], method: string, path: string, body: object) =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, {} as Env);

const newRow = { name: 'New Person', phone: '+60100000002', contact: '+60100000002' };

describe.each(WRITES)('saving on $path', ({ path, key, table, other }) => {
  it.each<[string, Caller]>([
    ['view', caller('view', OUTSOURCE)],
    ['edit', caller('edit', OUTSOURCE)],
    ['a position the area matrix does not decide', caller('view', { ...OUTSOURCE, scm_l2_configured: false })],
  ])('is refused for a caller limited to their own jobs (%s), and nothing changes', async (_why, who) => {
    const { app, sb } = harness(who);
    const before = JSON.stringify(sb.tables[table]);
    for (const [method, url] of [['PATCH', `${path}/${other}`], ['POST', path]] as const) {
      const res = await send(app, method, url, { active: true, ...newRow });
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(await res.text()).not.toContain('IC-');
    }
    expect(JSON.stringify(sb.tables[table])).toBe(before);
  });

  it('answers a caller who may not write the area without the personal fields', async () => {
    const res = await send(harness(caller('view')).app, 'PATCH', `${path}/${other}`, { active: true });
    expect(res.status).toBe(200);
    const row = ((await res.json()) as Record<string, Record<string, unknown>>)[key]!;
    expect(row.ic_number).toBeNull();
    expect(row.personal_hidden).toBe(true);
  });

  it('answers a maintainer with the whole row', async () => {
    const res = await send(harness(caller('edit')).app, 'PATCH', `${path}/${other}`, { active: true });
    expect(res.status).toBe(200);
    const row = ((await res.json()) as Record<string, Record<string, unknown>>)[key]!;
    expect(row.ic_number).toBe(`IC-${other}`);
  });
});

describe('a driver photo', () => {
  it('cannot be replaced by a caller limited to their own jobs', async () => {
    const res = await harness(caller('edit', OUTSOURCE)).app.request('/drivers/b/photo', { method: 'POST', body: 'x' }, {} as Env);
    expect(res.status).toBe(403);
  });
});

describe('scmAreaWritable', () => {
  const admitsPatch = async (user: Caller): Promise<boolean> => {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use('*', async (c, next) => {
      c.set('user', user as unknown as Variables['user']);
      await next();
    });
    app.use('*', scmAreaGuard(AREA));
    app.patch('/', (c) => c.json({ ok: true }));
    return (await app.request('/', { method: 'PATCH' }, {} as Env)).status === 200;
  };

  it.each<[string, Caller]>([
    ['view', caller('view')],
    ['edit', caller('edit')],
    ['not decided by the matrix', caller('view', { scm_l2_configured: false })],
    ['wildcard', caller('view', { permissions: ['*'], permissions_set: new Set(['*']) })],
  ])('agrees with the guard on a write: %s', async (_name, user) => {
    expect(scmAreaWritable(user, AREA)).toBe(await admitsPatch(user));
  });

  it('receives the page-access map from the SCM auth bridge', async () => {
    const app = new Hono<{ Bindings: Env; Variables: Variables }>();
    app.use('*', async (c, next) => {
      c.set('user', caller('view') as unknown as Variables['user']);
      await next();
    });
    app.use('*', supabaseAuth);
    app.get('/', (c) => c.json({ writable: scmAreaWritable(c.get('houzsUser'), AREA), map: c.get('houzsUser')?.page_access }));
    const res = await app.request('/', {}, { SUPABASE_URL: 'http://localhost:1', SUPABASE_SERVICE_ROLE_KEY: 'test' } as unknown as Env);
    expect(await res.json()).toEqual({ writable: false, map: { [AREA]: 'view' } });
  });
});
