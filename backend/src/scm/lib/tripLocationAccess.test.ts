import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { scmAreaGuard } from '../middleware/area-guard';
import { isTripLocationPing, pingCallerAllowed } from './tripLocation';
import { ownFleetScope, type OwnFleetScope } from './deliveryScope';
import type { Env, Variables } from '../env';


const AREA = 'scm.transportation.drivers';
const driver = {
  permissions: ['scm.access'],
  scm_l2_configured: true,
  page_access: { [AREA]: 'view' },
};

function guarded(method: string, path: string) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', driver as unknown as Variables['user']);
    await next();
  });
  app.use('/api/scm/trips/*', scmAreaGuard(AREA, { writeBypass: (c) => isTripLocationPing(c.req.method, c.req.path) }));
  app.all('/api/scm/trips/*', (c) => c.json({ bypassed: c.get('scmWriteBypassed') === true }));
  return app.request(path, { method });
}

describe('trip location ping — area guard', () => {
  it('a driver with view reaches the ping handler, flagged as bypassed', async () => {
    const res = await guarded('POST', '/api/scm/trips/7f0c/location');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ bypassed: true });
  });

  it('every other trips write still needs edit', async () => {
    expect((await guarded('POST', '/api/scm/trips/7f0c/stops')).status).toBe(403);
    expect((await guarded('PATCH', '/api/scm/trips/7f0c')).status).toBe(403);
    expect((await guarded('POST', '/api/scm/trips/7f0c/location/extra')).status).toBe(403);
  });

  it('isTripLocationPing is POST + exactly /trips/:id/location', () => {
    expect(isTripLocationPing('POST', '/api/scm/trips/abc/location')).toBe(true);
    expect(isTripLocationPing('GET', '/api/scm/trips/abc/location')).toBe(false);
    expect(isTripLocationPing('POST', '/api/scm/trips/abc/locations/latest')).toBe(false);
  });
});

describe('trip location ping — pingCallerAllowed', () => {
  const crew = { driverIds: ['d1'], helperIds: ['h1', null] };
  const own = (d: string[], h: string[], plates: string[] = []): OwnFleetScope =>
    ({ mode: 'self', driverIds: new Set(d), helperIds: new Set(h), lorryPlates: new Set(plates) });

  it('the trip driver or helper is accepted', () => {
    expect(pingCallerAllowed(own(['d1'], []), crew)).toBe(true);
    expect(pingCallerAllowed(own([], ['h1']), crew)).toBe(true);
  });

  it('a lorry account pings the trip of its own plate, never another one', () => {
    const lorryStop = { driverIds: ['someone-else'], helperIds: [], lorryPlate: 'MCF 3084' };
    expect(pingCallerAllowed(own([], [], ['MCF3084']), lorryStop)).toBe(true);
    expect(pingCallerAllowed(own([], [], ['W1591T']), lorryStop)).toBe(false);
  });

  it('a driver of another trip is refused', () => {
    expect(pingCallerAllowed(own(['d2'], []), crew)).toBe(false);
  });

  it('an office user, who is on no crew, is refused', () => {
    expect(pingCallerAllowed(own([], []), crew)).toBe(false);
  });
});

describe('ownFleetScope', () => {
  const sbOf = (drivers: unknown[], helpers: unknown[], error: unknown = null) => ({
    from: (t: string) => ({ select: () => ({ eq: async () => ({ data: t === 'drivers' ? drivers : helpers, error }) }) }),
  });

  it('is empty for an office user and names the rows of a linked one', async () => {
    const office = await ownFleetScope(sbOf([], []), 5);
    expect(office && [office.driverIds.size, office.helperIds.size, office.lorryPlates.size]).toEqual([0, 0, 0]);
    const linked = await ownFleetScope(sbOf([{ id: 'd1', name: 'MCF 3084' }], [{ id: 'h1' }]), 6);
    expect(linked && [[...linked.driverIds], [...linked.helperIds], [...linked.lorryPlates]]).toEqual([['d1'], ['h1'], ['MCF3084']]);
  });

  it('is null when the lookup failed', async () => {
    expect(await ownFleetScope(sbOf([], [], { message: 'busy' }), 5)).toBeNull();
  });
});
