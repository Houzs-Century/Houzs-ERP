import { describe, expect, it } from 'vitest';
import { planFlowSettingsChange } from './delivery-invoice-settings';

const OFF = { enabled: false, fromDate: null };
const TODAY = '2026-12-09';

describe('switching the delivery-to-invoice flow', () => {
  it('switches on only with a start day of today or later', () => {
    expect(planFlowSettingsChange(OFF, { enabled: true }, TODAY)).toMatchObject({ ok: false });
    expect(planFlowSettingsChange(OFF, { enabled: true, fromDate: '2026-12-08' }, TODAY)).toMatchObject({ ok: false });
    expect(planFlowSettingsChange(OFF, { enabled: true, fromDate: '2026-12-09' }, TODAY))
      .toEqual({ ok: true, settings: { enabled: true, fromDate: '2026-12-09' } });
    expect(planFlowSettingsChange(OFF, { enabled: true, fromDate: '2027-01-01' }, TODAY))
      .toEqual({ ok: true, settings: { enabled: true, fromDate: '2027-01-01' } });
  });

  it('can move a start day that has not come yet', () => {
    const planned = { enabled: true, fromDate: '2027-01-01' };
    expect(planFlowSettingsChange(planned, { enabled: true, fromDate: '2026-12-15' }, TODAY))
      .toEqual({ ok: true, settings: { enabled: true, fromDate: '2026-12-15' } });
  });

  it('cannot move a start day that has passed while the flow is on', () => {
    const running = { enabled: true, fromDate: '2026-12-01' };
    expect(planFlowSettingsChange(running, { enabled: true, fromDate: '2026-12-20' }, TODAY)).toMatchObject({ ok: false });
    expect(planFlowSettingsChange(running, { enabled: true, fromDate: '2026-12-01' }, TODAY))
      .toEqual({ ok: true, settings: running });
  });

  it('always switches off, keeping the day for the record', () => {
    const running = { enabled: true, fromDate: '2026-12-01' };
    expect(planFlowSettingsChange(running, { enabled: false }, TODAY))
      .toEqual({ ok: true, settings: { enabled: false, fromDate: '2026-12-01' } });
    expect(planFlowSettingsChange(running, {}, TODAY)).toMatchObject({ ok: false });
  });
});
