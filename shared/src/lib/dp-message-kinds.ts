/** The WhatsApp messages a DP delivery with no Sales Order can send. The other kinds read facts only a
 *  Sales Order carries (balance, amend reason with its original date, East Malaysia shipment). */
export const DP_SEND_KINDS = [
  'delivery', 'amend', 'driver_info', 'reminder_1', 'reminder_2', 'reminder_3', 'delivery_completed',
] as const;

export const isDpSendKind = (kind: string): boolean => (DP_SEND_KINDS as readonly string[]).includes(kind);
