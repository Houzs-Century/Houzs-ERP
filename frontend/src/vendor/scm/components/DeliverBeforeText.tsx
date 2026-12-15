import { fmtDate } from '@2990s/shared';
import { cn } from '../../../lib/utils';
import { OVERDUE_CLASS } from '../../../lib/tableHighlight';
import { DELIVER_BEFORE_LATE_TITLE } from '../lib/deliver-before';

/** A Deliver Before date. Red (the list overdue style) in place of `toneClassName`
 *  when `late`. Display only. */
export function DeliverBeforeText({ value, late, className, toneClassName }: {
  value: string | null | undefined;
  late: boolean;
  className: string | null;
  toneClassName: string | null;
}) {
  const red = Boolean(value) && late;
  return (
    <span
      className={cn(className, red ? OVERDUE_CLASS : toneClassName)}
      title={red ? DELIVER_BEFORE_LATE_TITLE : undefined}
      data-deliver-before-late={red ? 'true' : undefined}
    >
      {fmtDate(value ?? null)}
    </span>
  );
}
