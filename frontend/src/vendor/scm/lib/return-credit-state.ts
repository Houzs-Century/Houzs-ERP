
export type ReturnCreditState = 'NOT_INVOICED' | 'AWAITING' | 'DRAFTED' | 'ISSUED' | 'UNKNOWN';

export const RETURN_CREDIT_LABEL: Record<ReturnCreditState, string> = {
  NOT_INVOICED: 'No credit note needed — never invoiced',
  AWAITING: 'Awaiting credit note',
  DRAFTED: 'Credit note drafted',
  ISSUED: 'Credit note issued',
  UNKNOWN: 'Credit note status could not be read',
};

/** The badge tone each state shows in. */
export const RETURN_CREDIT_TONE: Record<ReturnCreditState, 'warning' | 'success' | 'neutral' | 'error'> = {
  NOT_INVOICED: 'neutral', AWAITING: 'warning', DRAFTED: 'neutral', ISSUED: 'success', UNKNOWN: 'error',
};

export const returnCreditLabel = (state: unknown): string =>
  typeof state === 'string' && Object.prototype.hasOwnProperty.call(RETURN_CREDIT_LABEL, state) ? RETURN_CREDIT_LABEL[state as ReturnCreditState] : '';

/** A return still awaiting its note after a person cancelled one: Finance
 *  raises the next, never the daily run. Null when that is not the case. */
export const returnCreditLeftText = (state: unknown, cancelled: readonly string[] | null | undefined): string | null =>
  state === 'AWAITING' && cancelled?.length
    ? `${cancelled.join(', ')} ${cancelled.length === 1 ? 'was' : 'were'} cancelled, so the system raises no new one by itself.`
    : null;

/** What cancelling a note adds to its question when the note credits a return. */
export const cancelReturnNoteText = (deliveryReturnId: string | null | undefined): string =>
  deliveryReturnId ? ' The system does not raise it again by itself: create it from the delivery return if the goods are still to be credited.' : '';
