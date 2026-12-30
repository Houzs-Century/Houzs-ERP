/** Ready for Postage Confirm, nothing sent yet: it holds no stock. */
export const TO_SEND_POSTAGE = 'To Send Postage';
/** Postage Confirm was sent: it holds stock like any messaged order. */
export const DONE_POSTAGE = 'Done Postage';

/** The 28 customer-message follow-up statuses of the board's "Delivery Status" column, blank allowed besides (owner 2026-10-22). Kept the same as the frontend MESSAGE_STATUSES (delivery-planning-queries.ts); not the coarse scm.delivery_state. */
export const HC_MESSAGE_STATUS_VALUES = [
  'To Send Delivery Date', 'Done Send',
  'To Send Driver Info', 'Done Driver Information',
  'To Send Collect Balance', 'Done Balance Collection',
  'To Send Postpone Reason', 'Done Postpone Reason',
  TO_SEND_POSTAGE, DONE_POSTAGE,
  'Done Amend', 'Done Delivered',
  'To Remind Customer Reply (1)', 'To Remind Customer Reply (2)', 'To Remind Customer Reply (3)',
  'Done Remind (1)', 'Done Remind (2)', 'Done Remind (3)',
  'Done Scheduling', 'Pending Reschedule (D)',
  'Not Sent (D)', 'Not Sent (A)', 'Invalid Data',
  'Done Shipout', 'Pending Delivery (EM)', 'Customer Confirm Shipment',
  'Pending Reschedule (A)', 'Pending Customer Reply (D)',
] as const;
