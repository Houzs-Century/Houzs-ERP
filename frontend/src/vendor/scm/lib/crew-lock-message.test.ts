import { describe, expect, it } from 'vitest';
import { crewLockedText, settledLockMessage } from './crew-lock-message';
import { humanApiError } from './authed-fetch';

const DB_REFUSAL = 'crew_locked_settled: payroll for 2026-11 is approved, so the driver, helper and lorry of this job can no longer change';

describe('settled-month crew lock message', () => {
  it('names the month and tells logistics to contact the Finance team, not to reopen payroll', () => {
    const text = settledLockMessage('2026-11');
    expect(text).toContain('November 2026');
    expect(text).toContain('please contact the Finance team');
    expect(text).not.toMatch(/Draft|HR > Payroll/);
  });

  it('turns the database refusal into the same sentence', () => {
    expect(crewLockedText(DB_REFUSAL)).toBe(settledLockMessage('2026-11'));
    expect(crewLockedText('update_failed: something else')).toBeNull();
  });

  it('the DO page and Last Mile get it through the shared API error text', () => {
    const body = JSON.stringify({ error: 'crew_save_failed', reason: DB_REFUSAL });
    expect(humanApiError(500, body)).toBe(settledLockMessage('2026-11'));
    const trip = JSON.stringify({ error: 'update_failed', reason: DB_REFUSAL });
    expect(humanApiError(500, trip)).toBe(settledLockMessage('2026-11'));
  });
});
