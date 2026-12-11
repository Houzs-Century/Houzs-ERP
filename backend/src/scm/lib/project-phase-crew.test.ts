import { describe, expect, it } from 'vitest';
import { addLorryToPhaseCrew, assignProjectPhaseLorry } from './project-phase-crew';

const ADD = { plate: 'VRH 9058', at: '2026-12-11T09:00', drivers: [{ name: 'Driver A', phone: '000-0000001' }], helpers: [{ name: 'Helper A', phone: null }] };
const read = (r: ReturnType<typeof addLorryToPhaseCrew>) => { if (!r.ok) throw new Error(r.reason); return JSON.parse(r.json); };

describe('addLorryToPhaseCrew', () => {
  it('an empty crew gets one lorry in the Projects editor shape', () => {
    for (const empty of [null, '', '{}']) {
      expect(read(addLorryToPhaseCrew(empty, ADD))).toEqual({
        lorry_crew: [{ plate: 'VRH 9058', provider: '', at: '2026-12-11T09:00', drivers: [{ name: 'Driver A', phone: '000-0000001' }], helpers: [{ name: 'Helper A', phone: '' }] }],
        drivers: [{ name: 'Driver A', phone: '000-0000001' }],
        helpers: [{ name: 'Helper A', phone: '' }],
        lorries: ['VRH 9058'],
        outsourced: { enabled: false, entries: [] },
        remark: '',
        outsourced_remark: '',
      });
    }
  });

  it('keeps the other lorry, the outsourced vehicles and both remarks', () => {
    const before = JSON.stringify({
      lorry_crew: [{ plate: 'VNB 9058', provider: '', at: '2026-12-11T08:00', drivers: [{ name: 'Driver B', phone: '' }], helpers: [{ name: 'Helper B', phone: '' }, { name: 'Helper C', phone: '' }] }],
      outsourced: { enabled: true, entries: [{ name: 'Lalamove', phone: '', plate: 'W 1 T' }] },
      remark: 'bring ladder', outsourced_remark: 'pay cash',
    });
    const after = read(addLorryToPhaseCrew(before, ADD));
    expect(after.lorry_crew).toHaveLength(2);
    expect(after.lorry_crew[0]).toEqual(JSON.parse(before).lorry_crew[0]);
    expect(after.lorries).toEqual(['VNB 9058', 'VRH 9058']);
    expect(after.drivers.map((d: { name: string }) => d.name)).toEqual(['Driver B', 'Driver A']);
    expect(after.helpers.map((d: { name: string }) => d.name)).toEqual(['Helper B', 'Helper C', 'Helper A']);
    expect(after.outsourced).toEqual(JSON.parse(before).outsourced);
    expect(after.remark).toBe('bring ladder');
    expect(after.outsourced_remark).toBe('pay cash');
  });

  it('a crew named with no lorry takes the plate instead of gaining a second entry', () => {
    const before = JSON.stringify({ lorry_crew: [{ plate: '', at: '2026-12-11T10:00', drivers: [{ name: 'Old Driver', phone: '' }], helpers: [{ name: 'Kept Helper', phone: '' }] }] });
    const after = read(addLorryToPhaseCrew(before, { ...ADD, helpers: [] }));
    expect(after.lorry_crew).toEqual([{ plate: 'VRH 9058', provider: '', at: '2026-12-11T10:00', drivers: [{ name: 'Driver A', phone: '000-0000001' }], helpers: [{ name: 'Kept Helper', phone: '' }] }]);
  });

  it('reads the older flat shape', () => {
    const after = read(addLorryToPhaseCrew(JSON.stringify({ drivers: [{ name: 'Driver B' }], helpers: [], lorries: ['VNB9058'] }), ADD));
    expect(after.lorries).toEqual(['VNB9058', 'VRH 9058']);
    expect(after.lorry_crew[0].drivers).toEqual([{ name: 'Driver B', phone: '' }]);
  });

  it('refuses a plate already on the job, however it is spaced', () => {
    const before = JSON.stringify({ lorry_crew: [{ plate: 'vrh9058', drivers: [], helpers: [] }] });
    expect(addLorryToPhaseCrew(before, ADD)).toEqual({ ok: false, reason: 'plate_exists' });
  });

  it('refuses a crew it cannot read rather than replacing it', () => {
    expect(addLorryToPhaseCrew('{not json', ADD)).toEqual({ ok: false, reason: 'unreadable' });
    expect(addLorryToPhaseCrew('[1]', ADD)).toEqual({ ok: false, reason: 'unreadable' });
  });
});

function ctx(row: { crew: string | null; start_at: string | null } | null, changes = 1, allowed: number[] | undefined = [1, 2]) {
  const calls: Array<{ sql: string; binds: unknown[] }> = [];
  const prepare = (sql: string) => ({
    bind: (...binds: unknown[]) => ({
      first: async () => { calls.push({ sql, binds }); return row; },
      run: async () => { calls.push({ sql, binds }); return { meta: { changes } }; },
    }),
  });
  const c = { env: { DB: { prepare } }, get: (k: string) => (k === 'allowedCompanyIds' ? allowed : undefined) };
  return { c, calls };
}
const BODY = { plate: 'VRH 9058', drivers: [{ name: 'Driver A', phone: null }], helpers: [] };

describe('assignProjectPhaseLorry', () => {
  it('writes the dismantle crew, timed at the phase start, guarded on the crew it read', async () => {
    const { c, calls } = ctx({ crew: null, start_at: '2026-12-11T18:00' });
    const r = await assignProjectPhaseLorry(c, '10', 'DISMANTLE', BODY);
    expect(r.status).toBe(200);
    expect(calls[0]!.sql).toContain('dismantle_crew AS crew');
    expect(calls[1]!.sql).toContain('UPDATE projects SET dismantle_crew = ?');
    expect(calls[1]!.sql).toContain("COALESCE(dismantle_crew, '') = ?");
    expect(calls[1]!.sql).not.toContain('setup_crew');
    for (const call of calls) expect(call.sql).toContain('AND company_id IN (1,2)');
    expect(JSON.parse(String(calls[1]!.binds[0])).lorry_crew[0].at).toBe('2026-12-11T18:00');
    expect(calls[1]!.binds.slice(1)).toEqual([10, '']);
  });

  it('a project outside the caller\'s companies, archived or unknown is not found and not written', async () => {
    const { c, calls } = ctx(null);
    expect((await assignProjectPhaseLorry(c, '10', 'SETUP', BODY)).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('a crew saved in between is refused, not overwritten', async () => {
    const { c } = ctx({ crew: '{}', start_at: '2026-12-11' }, 0);
    const r = await assignProjectPhaseLorry(c, '10', 'SETUP', BODY);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('crew_changed');
  });

  it('refuses a plate already on the job and a phase with no date, with no write', async () => {
    const dup = ctx({ crew: JSON.stringify({ lorry_crew: [{ plate: 'VRH9058' }] }), start_at: '2026-12-11' });
    expect((await assignProjectPhaseLorry(dup.c, '10', 'SETUP', BODY)).body.error).toBe('plate_exists');
    expect(dup.calls).toHaveLength(1);
    const noDate = ctx({ crew: null, start_at: null });
    expect((await assignProjectPhaseLorry(noDate.c, '10', 'SETUP', BODY)).body.error).toBe('no_date');
    expect(noDate.calls).toHaveLength(1);
  });

  it('a non-numeric id is refused before any read', async () => {
    const { c, calls } = ctx(null);
    expect((await assignProjectPhaseLorry(c, '10#SETUP', 'SETUP', BODY)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
