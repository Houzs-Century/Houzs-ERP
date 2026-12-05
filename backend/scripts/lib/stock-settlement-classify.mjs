/* Cause class of one stock bucket whose movement ledger (mv) differs from its open
   lots, for check-stock-settlement.mjs. First match wins, in LEDGER_CLASSES order.
     blankLots              open lots of the blank-variant bucket, same company + warehouse + item
     hasNegativeFullSibling a full-spec bucket of the same item + warehouse has a negative ledger
     acShort / otherShort   units AutoCount-cutover / other outflows took off the ledger and drew
                            from no lot */
export const LEDGER_CLASSES = [
  'FULLSPEC_FROM_BLANK',
  'BLANK_SIDE_OF_FULLSPEC',
  'AC_SHORT_OUTFLOW',
  'AC_NEGATIVE_OPENING',
  'NEGATIVE_LEDGER',
  'SHORT_OUTFLOW',
  'LOTS_BELOW_LEDGER',
  'OTHER',
];

export function classifyBucket({ vk, mv, lots, blankLots, hasNegativeFullSibling, acShort, otherShort }) {
  if (vk !== '' && mv < 0 && blankLots > 0) return 'FULLSPEC_FROM_BLANK';
  if (vk === '' && lots > Math.max(mv, 0) && hasNegativeFullSibling) return 'BLANK_SIDE_OF_FULLSPEC';
  if (acShort > 0 && lots > Math.max(mv, 0)) return mv < 0 ? 'AC_NEGATIVE_OPENING' : 'AC_SHORT_OUTFLOW';
  if (acShort > 0 && mv < 0) return 'AC_NEGATIVE_OPENING';
  if (mv < 0) return 'NEGATIVE_LEDGER';
  if (lots > mv && otherShort > 0) return 'SHORT_OUTFLOW';
  if (lots < mv) return 'LOTS_BELOW_LEDGER';
  return 'OTHER';
}
