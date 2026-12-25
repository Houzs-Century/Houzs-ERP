import { describe, expect, test } from 'vitest';
import { projectLegOf, toArrangeActionOf, toArrangeNeedsLorry, toArrangeSlotTarget, type ToArrangeCrew, type ToArrangeNames } from './to-arrange-assign';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const DAY = '2026-12-11';
const CREW: ToArrangeCrew = { lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: 'helper-1', helper2Id: '' };
const NAMES: ToArrangeNames = { plate: 'VRH 9058', driver: { name: 'Driver A', phone: '000-0000001' }, helpers: [{ name: 'Helper A', phone: null }] };
const row = (over: Record<string, unknown>) => ({ row_type: 'so', so_doc_no: 'SO-0001', assr_id: null, job_kind: null, ...over }) as unknown as PlanningOrder;
const so = row({});
const dp = row({ row_type: 'dp', so_doc_no: 'DP:7' });
const leg = row({ row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup', assr_id: 9, job_kind: 'customer_pickup' });
const leg2 = row({ row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup#2', assr_id: 9, job_kind: 'customer_pickup' });
const project = row({ row_type: 'project', so_doc_no: 'PRJ:10#SETUP' });

describe('To arrange: which rows the bulk bar assigns', () => {
  test('every job needs a lorry; a sales order may take a driver alone', () => {
    expect([so, dp, leg, project].map(toArrangeNeedsLorry)).toEqual([false, true, true, true]);
  });

  test('a project row key names its project and phase', () => {
    expect(projectLegOf('PRJ:10#SETUP')).toEqual({ id: '10', phase: 'SETUP' });
    expect(projectLegOf('PRJ:10#DISMANTLE')).toEqual({ id: '10', phase: 'DISMANTLE' });
    expect(projectLegOf('PRJ:10#OTHER')).toBeNull();
    expect(projectLegOf('DP:7')).toBeNull();
  });
});

describe('To arrange: the write each row type gets', () => {
  test('a sales order is scheduled onto the day with its stop number', () => {
    expect(toArrangeActionOf(so, DAY, CREW, NAMES, 3)).toEqual({
      kind: 'schedule',
      vars: { type: 'so', id: 'SO-0001', scheduleDate: DAY, tripDate: DAY, lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: 'helper-1', helper2Id: null, stopNo: 3 },
    });
  });

  test('a DP job takes its lorry and crew through the DP crew write, by its own id', () => {
    expect(toArrangeActionOf(dp, DAY, CREW, NAMES, 1)).toEqual({
      kind: 'dpCrew',
      vars: { id: '7', lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: 'helper-1', helper2Id: null },
    });
  });

  test('a service-case leg rides the picked day without its date being re-confirmed', () => {
    const a = toArrangeActionOf(leg, DAY, CREW, NAMES, 1);
    expect(a).toEqual({
      kind: 'schedule',
      vars: { type: 'assr', id: '9', jobKind: 'customer_pickup', assrSeq: 1, tripDate: DAY, lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: 'helper-1', helper2Id: null },
    });
    expect(a && 'scheduleDate' in a.vars).toBe(false);
  });

  test('a second pickup of the same case is addressed by its own occurrence', () => {
    const a = toArrangeActionOf(leg2, DAY, CREW, NAMES, 1);
    expect(a?.kind === 'schedule' && a.vars.assrSeq).toBe(2);
  });

  test('a job is never written without a lorry (a null lorry would take a service leg OFF its run)', () => {
    const noLorry = { ...CREW, lorryId: '' };
    expect(toArrangeActionOf(dp, DAY, noLorry, NAMES, 1)).toBeNull();
    expect(toArrangeActionOf(leg, DAY, noLorry, NAMES, 1)).toBeNull();
    expect(toArrangeActionOf(so, DAY, noLorry, NAMES, 1)?.vars).toMatchObject({ lorryId: null });
  });

  test('a project setup gains the lorry and crew BY NAME on the project, for its own phase', () => {
    expect(toArrangeActionOf(project, DAY, CREW, NAMES, 1)).toEqual({
      kind: 'projectCrew',
      vars: { id: '10', phase: 'SETUP', plate: 'VRH 9058', drivers: [{ name: 'Driver A', phone: '000-0000001' }], helpers: [{ name: 'Helper A', phone: null }] },
    });
  });

  test('a project job with no lorry or no driver resolved gets no write', () => {
    expect(toArrangeActionOf(project, DAY, { ...CREW, lorryId: '' }, NAMES, 1)).toBeNull();
    expect(toArrangeActionOf(project, DAY, CREW, { ...NAMES, plate: null }, 1)).toBeNull();
    expect(toArrangeActionOf(project, DAY, CREW, { ...NAMES, driver: null }, 1)).toBeNull();
  });
});

describe('To arrange: where a job keeps its time slot', () => {
  test('on the DP order, or on the service-case leg; a sales order uses its DO', () => {
    expect(toArrangeSlotTarget(dp)).toEqual({ type: 'dp', id: '7' });
    expect(toArrangeSlotTarget(leg2)).toEqual({ type: 'assr', id: '9', jobKind: 'customer_pickup', assrSeq: 2 });
    expect(toArrangeSlotTarget(so)).toBeNull();
    expect(toArrangeSlotTarget(project)).toBeNull();
  });
});
