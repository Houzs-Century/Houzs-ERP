import { transferToLabel } from '../../../../../shared/src/vendor/shared/transfer-vocabulary';

/** The words before a sales invoice is cancelled: one copy for the desktop page
 *  and the phone. What they promise is the backend's `leftToFinance` rule
 *  (scm/lib/delivery-invoice-flow.ts). */
export const siCancelPrompt = (invoiceNumber: string | null) => ({
  title: invoiceNumber ? `Cancel invoice ${invoiceNumber}?` : 'Cancel this invoice?',
  body: `This reverses any posted revenue via a contra JE. The system does not invoice the delivered goods again by itself: to bill them later, reopen this invoice or use ${transferToLabel('si')} on the delivery order.`,
  confirmLabel: 'Cancel invoice',
});
