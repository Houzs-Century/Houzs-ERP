// A 3PL lorry account must NOT see Fleet / Drivers / Helpers / Regions in the
// mobile menu (all gate on scm.transportation.drivers) while keeping Last Mile
// Delivery (Driver) (scm.transportation.last_mile) and the board READ (which
// inherits read from last_mile). Owner, one phone per lorry. This pins the page-
// access RESOLUTION the restrict-3pl-driver-fleet-menu.mjs script relies on:
// lowering the role's drivers key to none hides the four items; last_mile=view
// survives; and the in-house "Driver" role (drivers=view) is unaffected.
import { describe, expect, test } from 'vitest';
import { resolvePositionAccessFromRows } from '../src/services/pageAccess';
import { resolveMemberPageAccess } from '../src/services/memberPageAccess';

// What role "3PL Driver" looks like AFTER the script (drivers lowered to none).
const THREEPL_ROWS_AFTER = [
  { page_key: 'scm.transportation', level: 'none' },
  { page_key: 'scm.transportation.drivers', level: 'none' },     // lowered -> the 4 menu items hide
  { page_key: 'scm.transportation.last_mile', level: 'view' },   // kept -> Last Mile shows, board read inherits
];
// What role "Driver" (in-house) looks like — the script must NOT touch it.
const INHOUSE_ROWS = [
  { page_key: 'scm.transportation', level: 'view' },
  { page_key: 'scm.transportation.drivers', level: 'view' },
  { page_key: 'scm.transportation.last_mile', level: 'view' },
];

describe('3PL Driver menu restriction — page-access resolution', () => {
  test('drivers=none + explicit last_mile=view resolves to drivers=none (4 items hidden), last_mile=view (board read inherits)', () => {
    const acc = resolvePositionAccessFromRows(THREEPL_ROWS_AFTER);
    expect(acc['scm.transportation.drivers']).toBe('none');
    expect(acc['scm.transportation.last_mile']).toBe('view');
  });

  test('before the fix (drivers=view) the menu is visible — the change is what flips it', () => {
    const before = resolvePositionAccessFromRows([
      { page_key: 'scm.transportation', level: 'none' },
      { page_key: 'scm.transportation.drivers', level: 'view' },
      { page_key: 'scm.transportation.last_mile', level: 'view' },
    ]);
    expect(before['scm.transportation.drivers']).toBe('view');
  });

  test('the in-house "Driver" role keeps drivers=view (the script does not touch it)', () => {
    const acc = resolvePositionAccessFromRows(INHOUSE_ROWS);
    expect(acc['scm.transportation.drivers']).toBe('view');
    expect(acc['scm.transportation.last_mile']).toBe('view');
  });

  test('for a TITLED account whose role carries rows, the ROLE rows drive page access (so the role change takes effect)', () => {
    // Outsource Transporter is a titled, restricted position; resolveMemberPageAccess
    // uses the role rows when the role has them (positionPolicy whitelist is only the
    // no-rows fallback), so lowering the role's drivers key hides the account's menu.
    const res = resolveMemberPageAccess({
      permissionsSet: new Set<string>(),
      positionId: 23,
      positionName: 'Outsource Transporter',
      departmentName: 'Operation',
      positionPolicy: null,
      roleRows: THREEPL_ROWS_AFTER,
    });
    expect(res.pageAccess['scm.transportation.drivers']).toBe('none');
    expect(res.pageAccess['scm.transportation.last_mile']).toBe('view');
  });
});
