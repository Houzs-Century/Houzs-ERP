import { describe, it, expect } from 'vitest';
import { addHelperToLeg, crewNames, parseCrew } from '../scripts/lib/project-crew-add-helper.mjs';

// A faithful slice of public.projects id 2289 (PULAU PINANG [2990s Sofa] @
// Penang Waterfront) setup_crew: three setup legs, two on VRH9058 at different
// departure times. The 27/10 leg is the one Mohammad Monir rode but was left
// off. Phones are placeholders here (repo is public) — the real edit sources
// the phone from the DB at run time.
const CREW = JSON.stringify({
  lorry_crew: [
    { plate: 'VRH9058', provider: '', at: '2026-10-26T00:00',
      drivers: [{ name: 'Shamsul fiqri bin samsuddin', phone: 'x' }],
      helpers: [{ name: 'YUNUS', phone: 'x' }, { name: 'MD BILLAL HOSSAIN', phone: 'x' }] },
    { plate: 'VRH9058', provider: '', at: '2026-10-27T00:00',
      drivers: [{ name: 'ABD KHALID BIN TA ARIF', phone: 'x' }],
      helpers: [{ name: 'MUHAMMAD SHAHFWAN', phone: 'x' }] },
    { plate: 'VRM9058', provider: '', at: '2026-10-28T15:00',
      drivers: [{ name: 'FASLIE ANAK DENNIS', phone: 'x' }],
      helpers: [{ name: 'SOWKAT ALI', phone: 'x' }, { name: 'JAMSED', phone: 'x' }] },
  ],
  drivers: [{ name: 'Shamsul fiqri bin samsuddin', phone: 'x' }],
  helpers: [{ name: 'YUNUS', phone: 'x' }, { name: 'MD BILLAL HOSSAIN', phone: 'x' },
            { name: 'MUHAMMAD SHAHFWAN', phone: 'x' }, { name: 'SOWKAT ALI', phone: 'x' }, { name: 'JAMSED', phone: 'x' }],
  lorries: ['VRH9058', 'VRH9058', 'VRM9058'],
  outsourced: { enabled: false, entries: [] }, remark: '', outsourced_remark: '',
});

const MONIR = { name: 'MOHAMMAD MONIR', phone: '+60-test' };
const PIN = { plate: 'VRH9058', at: '2026-10-27T00:00', expectDrivers: ['ABD KHALID BIN TA ARIF'], expectHelpers: ['MUHAMMAD SHAHFWAN'], helper: MONIR };

describe('addHelperToLeg', () => {
  it('adds the helper to the pinned 27/10 leg and the top-level list, leaving the 26/10 leg alone', () => {
    const r = addHelperToLeg(CREW, PIN);
    expect(r.status).toBe('ok');
    expect(r.after.helpers).toEqual(['MUHAMMAD SHAHFWAN', 'MOHAMMAD MONIR']);
    expect(r.topAdded).toBe(true);

    const o = parseCrew(r.json);
    const leg27 = o.lorry_crew.find((l) => l.at === '2026-10-27T00:00');
    const leg26 = o.lorry_crew.find((l) => l.at === '2026-10-26T00:00');
    expect(crewNames(leg27.helpers)).toContain('MOHAMMAD MONIR');
    // the OTHER VRH9058 leg must be untouched — same plate, different departure
    expect(crewNames(leg26.helpers)).toEqual(['YUNUS', 'MD BILLAL HOSSAIN']);
    expect(crewNames(o.helpers)).toContain('MOHAMMAD MONIR');
    // the added entry carries name + phone, same shape as its neighbours
    expect(leg27.helpers.at(-1)).toEqual({ name: 'MOHAMMAD MONIR', phone: '+60-test' });
  });

  it('is inert on a second run (helper already present)', () => {
    const once = addHelperToLeg(CREW, PIN);
    const twice = addHelperToLeg(once.json, PIN);
    expect(twice.status).toBe('done');
  });

  it('matches the helper name case/space-insensitively when deciding "already there"', () => {
    const once = addHelperToLeg(CREW, PIN);
    const again = addHelperToLeg(once.json, { ...PIN, helper: { name: '  mohammad   monir ', phone: 'y' } });
    expect(again.status).toBe('done');
  });

  it('refuses when the leg crew is not what the plan expected', () => {
    const r = addHelperToLeg(CREW, { ...PIN, expectHelpers: ['SOMEONE ELSE'] });
    expect(r.status).toBe('refuse');
  });

  it('refuses when no leg matches the plate + departure time', () => {
    expect(addHelperToLeg(CREW, { ...PIN, at: '2026-10-27T09:00' }).status).toBe('refuse');
    expect(addHelperToLeg(CREW, { ...PIN, plate: 'WXY1234' }).status).toBe('refuse');
  });

  it('refuses malformed crew JSON instead of guessing', () => {
    expect(addHelperToLeg('not json', PIN).status).toBe('refuse');
    expect(addHelperToLeg(JSON.stringify({ drivers: [] }), PIN).status).toBe('refuse');
  });
});
