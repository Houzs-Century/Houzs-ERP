import { describe, expect, it } from 'vitest';
import {
  activeProblemReasons, DEFAULT_PROBLEM_REASONS, groupDeliveryProblems, problemActions, problemChip, problemFlowActive, problemOutcome,
  problemSituation, type DeliveryProblem, type DeliveryProblemConfig, type ProblemReasonView,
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

describe('Delivery Problems grouped by what happened, then by problem (owner 2026-12-18)', () => {
  const report = (id: string, kinds: string[], over: Partial<DeliveryProblem> = {}): DeliveryProblem => ({
    id, state: 'decide', holdsInvoice: false, notDelivered: false, reattemptDate: null, doId: `do-${id}`, doNumber: null, doStatus: null,
    soDocNo: null, customer: null, kinds, labels: kinds.map((k) => `L:${k}`), note: null, photoCount: 0, reportedAt: '2026-12-18T02:00:00Z',
    reportedBy: null, caseId: null, caseNo: null, caseStage: null, resolution: null, resolvedAt: null, resolvedBy: null, resolutionNote: null,
    invoiceNumbers: [], ...over,
  });
  const list = [reason('damaged', 10), reason('missing_part', 20), reason('wrong_item', 30), reason('customer_not_home', 60), reason('other', 90)];
  const shape = (groups: ReturnType<typeof groupDeliveryProblems>) =>
    groups.map((g) => [g.title, g.count, g.byProblem.map((b) => [b.label, b.problems.map((p) => p.id)])]);

  it('a report sits in the group of what happened to its delivery', () => {
    expect(problemSituation({ state: 'decide', holdsInvoice: true, notDelivered: true })).toBe('not_delivered');
    expect(problemSituation({ state: 'decide', holdsInvoice: false, notDelivered: true })).toBe('not_delivered');
    expect(problemSituation({ state: 'decide', holdsInvoice: false, notDelivered: false })).toBe('after_delivery');
    expect(problemSituation({ state: 'waiting_case', holdsInvoice: true, notDelivered: true })).toBe('waiting_case');
    expect(problemSituation({ state: 'handled', holdsInvoice: true, notDelivered: true })).toBe('not_delivered');
  });

  it('groups in a fixed order, then by problem in the Problem list order, with counts; empty groups are left out', () => {
    const problems = [
      report('a', ['other']),
      report('b', ['missing_part']),
      report('c', ['customer_not_home'], { holdsInvoice: true, notDelivered: true }),
      report('d', ['damaged']),
      report('e', ['missing_part']),
      report('f', ['other'], { notDelivered: true }),
    ];
    expect(shape(groupDeliveryProblems(problems, list))).toEqual([
      ['Not delivered', 2, [['L:customer_not_home', ['c']], ['L:other', ['f']]]],
      ['Reported after delivery', 4, [['L:damaged', ['d']], ['L:missing_part', ['b', 'e']], ['L:other', ['a']]]],
    ]);
  });

  it('a report with several problems sits once, under the first of them in the Problem list order', () => {
    const groups = groupDeliveryProblems([report('a', ['wrong_item', 'missing_part']), report('b', ['wrong_item'])], list);
    expect(shape(groups)).toEqual([['Reported after delivery', 2, [['L:missing_part', ['a']], ['L:wrong_item', ['b']]]]]);
    expect(groups[0]?.byProblem[0]?.problems[0]?.labels).toEqual(['L:wrong_item', 'L:missing_part']);
  });

  it('a report waiting for its service case has its own group after the two that need a decision', () => {
    const problems = [report('w', ['damaged'], { state: 'waiting_case', holdsInvoice: true, notDelivered: true }), report('a', ['damaged']), report('n', ['other'], { holdsInvoice: true })];
    expect(groupDeliveryProblems(problems, list).map((g) => g.key)).toEqual(['not_delivered', 'after_delivery', 'waiting_case']);
  });

  it('before the Problem list is read, keeps the order the reports came in; a reason no longer listed goes last', () => {
    const problems = [report('a', ['wrong_item']), report('b', ['gone_reason']), report('c', ['damaged'])];
    expect(shape(groupDeliveryProblems(problems, null))).toEqual([
      ['Reported after delivery', 3, [['L:wrong_item', ['a']], ['L:gone_reason', ['b']], ['L:damaged', ['c']]]],
    ]);
    expect(shape(groupDeliveryProblems(problems, list))).toEqual([
      ['Reported after delivery', 3, [['L:damaged', ['c']], ['L:wrong_item', ['a']], ['L:gone_reason', ['b']]]],
    ]);
  });

  it('a report with no problem picked has a group of its own name', () => {
    expect(shape(groupDeliveryProblems([report('a', [])], list))).toEqual([['Reported after delivery', 1, [['No problem picked', ['a']]]]]);
  });
});
