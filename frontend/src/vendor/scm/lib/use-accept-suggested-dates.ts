import { useState } from 'react';
import { fmtDate } from '@2990s/shared';
import { useConfirm } from '../components/ConfirmDialog';
import { useNotify } from '../components/NotifyDialog';
import type { PlanningOrder, useScheduleDelivery } from './delivery-planning-queries';
import { planAcceptDates, type DeliverySuggestion } from './suggest-delivery-date';

export type AcceptDates = { count: number; saving: boolean; run: () => Promise<void> };

/** Saves the ticked rows' suggested dates as their Delivery Dates, after a confirm. An order someone dated first is refused and named. */
export function useAcceptSuggestedDates(
  ticked: readonly PlanningOrder[],
  byRow: ReadonlyMap<string, DeliverySuggestion>,
  sched: Pick<ReturnType<typeof useScheduleDelivery>, 'mutateAsync'>,
): AcceptDates {
  const askConfirm = useConfirm();
  const notify = useNotify();
  const [saving, setSaving] = useState(false);
  const { saves, noDate } = planAcceptDates(ticked, byRow);
  const run = async () => {
    const days = [...new Set(saves.map((s) => s.date))].sort();
    if (!(await askConfirm({
      title: `Accept ${saves.length} suggested date${saves.length === 1 ? '' : 's'}?`,
      body: `Each order's suggested date is saved as its Delivery Date (${days.length === 1 ? fmtDate(days[0]!) : `${days.length} days, ${fmtDate(days[0]!)} to ${fmtDate(days.at(-1)!)}`}). No message is sent.${noDate > 0 ? ` ${noDate} ticked row${noDate === 1 ? ' has' : 's have'} no suggested date and stay${noDate === 1 ? 's' : ''} as is.` : ''}`,
      confirmLabel: `Accept ${saves.length}`,
    }))) return;
    setSaving(true);
    const failed: string[] = [];
    for (const s of saves) {
      try { await sched.mutateAsync({ ...s.target, scheduleDate: s.date, onlyIfUndated: true }); }
      catch (e) { failed.push(`${s.docNo} (${e instanceof Error ? e.message : 'not saved'})`); }
    }
    setSaving(false);
    void notify({
      title: failed.length ? 'Some dates were not saved' : 'Suggested dates accepted',
      body: `Saved ${saves.length - failed.length} of ${saves.length}.${failed.length ? ` Not saved: ${failed.join('; ')}.` : ''}`,
      tone: failed.length ? 'error' : 'info',
    });
  };
  return { count: saves.length, saving, run };
}
