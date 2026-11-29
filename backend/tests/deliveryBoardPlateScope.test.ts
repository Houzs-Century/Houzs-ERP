// A lorry account (Outsource Transporter named after a plate) must see EVERY job
// type on its plate in the Last Mile board — setup/dismantle (project rows),
// SO delivery, etc. — not only the SO/DP rows #6154 covered. This pins the board
// row scope (applyDeliveryRowScope) matching a project DISMANTLE and an SO row by
// the row's DISPLAYED lorry plate, whoever the assigned driver person is.
// Owner 2026-11-28 (one phone per lorry); follow-up to #6154.
import { describe, expect, test } from 'vitest';
import { applyDeliveryRowScope } from '../src/scm/routes/delivery-planning';
import type { DeliveryScope } from '../src/scm/lib/deliveryScope';

type Row = { row_type: string; so_doc_no: string; crew: { lorry: string | null } | null };

// dpTripIdByKey is empty, so applyDeliveryRowScope never touches sb (no dp/trip read).
const maps = {
  doByDoc: new Map<string, Array<{ id: string; doNumber: string; status: string }>>(),
  doDriverById: new Map<string, string | null>(),
  crewIdsByDo: new Map<string, { driverIds: string[]; helperIds: string[]; lorryPlate: string | null }>(),
  dpTripIdByKey: new Map<string, string | null>(),
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- never called (empty dpTripIdByKey); a stub stands in for the scm client
const sbUnused = {} as any;

// A lorry account: its own driver id is drv-self, its plate is W1591T.
const lorryScope: DeliveryScope = {
  mode: 'self', driverIds: new Set(['drv-self']), helperIds: new Set(), lorryPlates: new Set(['W1591T']),
};

describe('applyDeliveryRowScope — lorry-plate arm covers ALL job types', () => {
  test('a lorry account sees its project (DISMANTLE/SETUP) and SO rows by displayed plate, whoever the driver person is', async () => {
    const rows: Row[] = [
      { row_type: 'project', so_doc_no: 'PRJ:291#DISMANTLE', crew: { lorry: 'W1591T' } },   // its plate
      { row_type: 'so', so_doc_no: 'HC-SO-003885', crew: { lorry: 'W 1591 T' } },            // spaced → canonicalises, driver is a person
      { row_type: 'project', so_doc_no: 'PRJ:5#SETUP', crew: { lorry: 'W1591T / MCF3084' } }, // multi-plate leg, ours is one of them
      { row_type: 'project', so_doc_no: 'PRJ:999#SETUP', crew: { lorry: 'MCF3084' } },        // another lorry
      { row_type: 'so', so_doc_no: 'NO-LORRY', crew: { lorry: null } },                       // unassigned
    ];
    const out = await applyDeliveryRowScope(sbUnused, lorryScope, rows, maps);
    expect(out.map((r) => r.so_doc_no).sort()).toEqual(['HC-SO-003885', 'PRJ:291#DISMANTLE', 'PRJ:5#SETUP']);
  });

  test('an `all` (ops/dispatcher) scope returns every row unchanged (identity)', async () => {
    const rows: Row[] = [{ row_type: 'project', so_doc_no: 'PRJ:1#SETUP', crew: { lorry: 'ANYTHING' } }];
    const out = await applyDeliveryRowScope(sbUnused, { mode: 'all' }, rows, maps);
    expect(out).toBe(rows);
  });

  test('a person-driver self scope (name normalises to a non-plate) matches no row by plate', async () => {
    const person: DeliveryScope = {
      mode: 'self', driverIds: new Set(['drv-1']), helperIds: new Set(), lorryPlates: new Set(['ABDKHALIDBINTAARIF']),
    };
    const rows: Row[] = [{ row_type: 'project', so_doc_no: 'PRJ:1#DISMANTLE', crew: { lorry: 'W1591T' } }];
    expect(await applyDeliveryRowScope(sbUnused, person, rows, maps)).toEqual([]);
  });

  test('an unlinked fleet login (empty driverIds AND lorryPlates) sees nothing — still fail-closed', async () => {
    const closed: DeliveryScope = { mode: 'self', driverIds: new Set(), helperIds: new Set(), lorryPlates: new Set() };
    const rows: Row[] = [{ row_type: 'project', so_doc_no: 'PRJ:1#DISMANTLE', crew: { lorry: 'W1591T' } }];
    expect(await applyDeliveryRowScope(sbUnused, closed, rows, maps)).toEqual([]);
  });
});
