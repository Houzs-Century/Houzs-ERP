import type { DpCrewVars, PlanningOrder, ScheduleDeliveryVars } from '../../../vendor/scm/lib/delivery-planning-queries';
import { assrSeqOf } from '../../../vendor/scm/lib/delivery-job';
import { soRowTarget } from '../../../../../shared/src/lib/fleet-day/row-target';
import type { PhaseCrewPerson, ProjectPhaseCrewVars } from '../../../vendor/scm/lib/project-phase-crew-queries';

export type ToArrangeCrew = { lorryId: string; driverId: string; helper1Id: string; helper2Id: string };

type AssignRow = Pick<PlanningOrder, 'row_type' | 'so_doc_no' | 'assr_id' | 'job_kind' | 'split_part' | 'row_do_id'>;

/** The picked lorry and people by name: a project keeps its crew as names. */
export type ToArrangeNames = { plate: string | null; driver: PhaseCrewPerson | null; helpers: PhaseCrewPerson[] };

export type ToArrangeAction =
  | { kind: 'schedule'; vars: ScheduleDeliveryVars }
  | { kind: 'dpCrew'; vars: DpCrewVars }
  | { kind: 'projectCrew'; vars: ProjectPhaseCrewVars };

export type ToArrangeSlotTarget =
  | { type: 'dp'; id: string }
  | { type: 'assr'; id: string; jobKind: NonNullable<PlanningOrder['job_kind']> | undefined; assrSeq: number };

/** Does this row need a lorry picked before it can be assigned? A sales order
 *  may be crewed with a driver alone; a job may not. */
export function toArrangeNeedsLorry(o: Pick<PlanningOrder, 'row_type'>): boolean {
  return o.row_type !== 'so';
}

/** "PRJ:10#SETUP" -> project 10, SETUP. */
export function projectLegOf(soDocNo: string): { id: string; phase: 'SETUP' | 'DISMANTLE' } | null {
  const m = /^PRJ:(\d+)#(SETUP|DISMANTLE)$/.exec(soDocNo);
  return m ? { id: m[1]!, phase: m[2] as 'SETUP' | 'DISMANTLE' } : null;
}

const orNull = (v: string): string | null => v || null;

/** The write that puts one To-arrange row on the picked lorry with its crew, or
 *  null when it cannot be written. A job is never sent without a lorry: for a
 *  service-case leg a null lorry means "take it off its run". A project setup /
 *  dismantle gains the lorry on the project's own crew (owner 2026-12-11). */
export function toArrangeActionOf(o: AssignRow, date: string, crew: ToArrangeCrew, names: ToArrangeNames, stopNo: number): ToArrangeAction | null {
  const seats = { driverId: orNull(crew.driverId), helper1Id: orNull(crew.helper1Id), helper2Id: orNull(crew.helper2Id) };
  if (o.row_type === 'so') {
    return { kind: 'schedule', vars: { ...soRowTarget(o), scheduleDate: date, tripDate: date, lorryId: orNull(crew.lorryId), ...seats, stopNo } };
  }
  if (!crew.lorryId) return null;
  if (o.row_type === 'dp') {
    return { kind: 'dpCrew', vars: { id: o.so_doc_no.replace(/^DP:/, ''), lorryId: crew.lorryId, ...seats } };
  }
  if (o.row_type === 'assr' && o.assr_id != null && o.job_kind) {
    return {
      kind: 'schedule',
      vars: { type: 'assr', id: String(o.assr_id), jobKind: o.job_kind, assrSeq: assrSeqOf(o.so_doc_no), tripDate: date, lorryId: crew.lorryId, ...seats },
    };
  }
  const leg = o.row_type === 'project' ? projectLegOf(o.so_doc_no) : null;
  if (leg && names.plate && names.driver) {
    return { kind: 'projectCrew', vars: { ...leg, plate: names.plate, drivers: [names.driver], helpers: names.helpers } };
  }
  return null;
}

/** Where a job row keeps its time slot, or null for a sales order (its slot
 *  sits on the delivery order) and for a project row. */
export function toArrangeSlotTarget(o: AssignRow): ToArrangeSlotTarget | null {
  if (o.row_type === 'dp') return { type: 'dp', id: o.so_doc_no.replace(/^DP:/, '') };
  if (o.row_type === 'assr' && o.assr_id != null) {
    return { type: 'assr', id: String(o.assr_id), jobKind: o.job_kind ?? undefined, assrSeq: assrSeqOf(o.so_doc_no) };
  }
  return null;
}
