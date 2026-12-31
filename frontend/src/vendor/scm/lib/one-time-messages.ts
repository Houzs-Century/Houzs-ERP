import type { SendMessageKind } from './delivery-planning-queries';

type Entry = readonly [SendMessageKind, string, string];

const POSTAGE: Entry = ['postage', 'Postage Confirm', 'Confirm the postage address'];

export const oneTimeHint = (postageOn: boolean): string => `Pick one: postpone, driver info, balance, reminders,${postageOn ? '' : ' postage,'} thanks, East Malaysia`;

/** "One Time Send Now" of Delivery Planning. Postage Confirm is here only while postage by SPX is off: when on, it is sent from the Postage Planning tab. */
export const oneTimeMessages = (postageOn: boolean): readonly Entry[] => [
  ['postpone', 'Postpone', 'Move the date - reads the order reason and new date'],
  ['overdue_order', 'Overdue Order', 'Production delay - one-way heads-up, no new date'],
  ['driver_info', 'Driver Info', 'Day-before: date, time, driver, lorry plate'],
  ['balance_reminder', 'Balance Reminder', 'Outstanding balance + bank details (owing orders only)'],
  ['reminder_1', 'Reminder 1', 'No reply yet - first nudge'],
  ['reminder_2', 'Reminder 2', 'No reply yet - second nudge'],
  ['reminder_3', 'Reminder 3', 'No reply yet - final nudge'],
  ...(postageOn ? [] : [POSTAGE]),
  ['delivery_completed', 'Delivery Completed', 'Thank-you after delivery'],
  ['eastmy_prep', 'EM Prep Notice', 'East Malaysia - prep notice + confirm delivery details'],
  ['eastmy_shipped', 'EM Shipped', 'East Malaysia - shipped; reads Consignment + ETA from the row'],
  ['eastmy_arrived', 'EM Arrived', 'East Malaysia - arrived at EM port; reads warehouse arrival from the row'],
];
