import { describe, expect, it } from 'vitest';
import {
  activeProblemReasons, DEFAULT_PROBLEM_REASONS, problemActions, problemChip, problemFlowActive, problemOutcome,
  type DeliveryProblemConfig, type ProblemReasonView,
} from './delivery-problem-queries';

const reason = (code: string, sortOrder: number, active = true): ProblemReasonView => ({ code, label: code, needsNote: false, active, sortOrder });

describe('the Problem list', () => {
  it('a driver ticks only switched-on reasons, in the list order', () => {
    const list = [reason('b', 20), reason('off', 5, false), reason('a', 20), reason('c', 10)];
    expect(activeProblemReasons(list).map((r) => r.code)).toEqual(['c', 'a', 'b']);
  });

  it('the built-in list ends with the two reasons the owner added, Other needing a note', () => {
    expect(DEFAULT_PROBLEM_REASONS.slice(-5)).toEqual([
      { code: 'not_delivered', label: 'Not delivered, goods back on lorry', needsNote: false, active: true, sortOrder: 50 },
      { code: 'customer_not_home', label: 'Customer not home', needsNote: false, active: true, sortOrder: 60 },
      { code: 'refused_delivery', label: 'Customer refused the delivery', needsNote: false, active: true, sortOrder: 70 },
      { code: 'no_access', label: 'Cannot reach the site (road, lift or parking)', needsNote: false, active: true, sortOrder: 80 },
      { code: 'other', label: 'Other', needsNote: true, active: true, sortOrder: 90 },
    ]);
    expect(DEFAULT_PROBLEM_REASONS.filter((r) => r.needsNote).map((r) => r.code)).toEqual(['other']);
  });

  it('the new screens show only when the server says the flow runs today', () => {
    const config = (activeToday: boolean) => ({ flow: { enabled: true, fromDate: '2026-12-20', activeToday } }) as DeliveryProblemConfig;
    expect(problemFlowActive(config(true))).toBe(true);
    expect(problemFlowActive(config(false))).toBe(false);
    expect(problemFlowActive(undefined)).toBe(false);
  });
});

describe('a report on Delivery Problems', () => {
  it('wears a chip for where it stands', () => {
    expect(problemChip({ state: 'decide', holdsInvoice: true, notDelivered: true, resolution: null })).toEqual({ tone: 'orange', text: 'Not delivered: decide' });
    expect(problemChip({ state: 'decide', holdsInvoice: false, notDelivered: false, resolution: null })).toEqual({ tone: 'amber', text: 'Reported after delivery' });
    expect(problemChip({ state: 'waiting_case', holdsInvoice: true, notDelivered: true, resolution: null })).toEqual({ tone: 'blue', text: 'Waiting for service case' });
    expect(problemChip({ state: 'handled', holdsInvoice: true, notDelivered: true, resolution: 'rescheduled' })).toEqual({ tone: 'green', text: 'Rescheduled' });
    expect(problemChip({ state: 'handled', holdsInvoice: true, notDelivered: true, resolution: 'counted' })).toEqual({ tone: 'green', text: 'Done' });
    expect(problemChip({ state: 'decide', holdsInvoice: false, notDelivered: true, resolution: null })).toEqual({ tone: 'orange', text: 'Not delivered' });
  });

  it('offers Reschedule only for a delivery that did not happen, and a case only once', () => {
    const held = { state: 'decide' as const, holdsInvoice: true, caseId: null };
    expect(problemActions(held, true, true)).toEqual({ count: true, openCase: true, reschedule: true });
    expect(problemActions({ ...held, holdsInvoice: false }, true, true)).toEqual({ count: true, openCase: true, reschedule: false });
    expect(problemActions({ ...held, state: 'waiting_case', caseId: 31 }, true, true)).toEqual({ count: true, openCase: false, reschedule: true });
    expect(problemActions({ ...held, state: 'handled' }, true, true)).toEqual({ count: false, openCase: false, reschedule: false });
  });

  it('a caller without the permission sees no decision, and one who cannot open cases sees no case button', () => {
    const held = { state: 'decide' as const, holdsInvoice: true, caseId: null };
    expect(problemActions(held, false, true)).toEqual({ count: false, openCase: true, reschedule: false });
    expect(problemActions(held, true, false)).toEqual({ count: true, openCase: false, reschedule: true });
  });

  it('says what happened, with the invoice when there is one', () => {
    const base = { state: 'handled' as const, caseNo: null, invoiceNumbers: [] as string[] };
    expect(problemOutcome({ ...base, resolution: 'counted', invoiceNumbers: ['HC-SI-001'] })).toBe('Counted as delivered, invoiced on HC-SI-001');
    expect(problemOutcome({ ...base, resolution: 'counted' })).toBe('Counted as delivered');
    expect(problemOutcome({ ...base, resolution: 'case_closed', invoiceNumbers: ['HC-SI-002'] })).toBe('Service case completed, invoiced on HC-SI-002');
    expect(problemOutcome({ ...base, resolution: 'case_closed' })).toBe('Service case completed');
    expect(problemOutcome({ ...base, resolution: 'rescheduled' })).toBe('Rescheduled: the delivery order was cancelled');
    expect(problemOutcome({ ...base, state: 'waiting_case', resolution: null, caseNo: 'ASSR/2612-001' })).toBe('Waiting for service case ASSR/2612-001');
    expect(problemOutcome({ ...base, resolution: null, caseNo: 'ASSR/2612-001' })).toBe('Service case ASSR/2612-001 opened');
    expect(problemOutcome({ ...base, resolution: null })).toBe('Handled');
    expect(problemOutcome({ ...base, state: 'decide', resolution: null })).toBe('Waiting for Operation');
  });
});
