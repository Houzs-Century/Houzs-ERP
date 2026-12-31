import { describe, expect, test } from 'vitest';
// @ts-expect-error plain .mjs module
import { compareGrnRead, copiedFromExamples, failureReason, sameRead } from '../scripts/lib/ab-grn-compare.mjs';
import { grnExamplesText } from '../src/scm/lib/grn-scan-extract';

const line = (itemCode: string, qty: number, poNo: string | null = null) => ({ itemCode, barcode: null, description: null, qty, poNo, rack: null });
const read = { supplierName: 'A', poNo: 'PO-010070', doNo: 'DO-55231', deliveryDate: null, lines: [line('SF9050', 2), line('CH9015', 3)] };

describe('compareGrnRead', () => {
  test('quantities as text and in another order still agree with the posted receipt', () => {
    expect(compareGrnRead(read, { doNo: 'do 55231', lines: [{ qty: '3' }, { qty: '2' }] })).toEqual({ totalQty: true, qtyPerLine: true, doNo: true });
  });
  test('the right total over the wrong lines is not the right quantity per line', () => {
    expect(compareGrnRead(read, { doNo: 'DO-1', lines: [{ qty: 4 }, { qty: 1 }] })).toEqual({ totalQty: true, qtyPerLine: false, doNo: false });
  });
  test('a receipt with no supplier number is not scored on it', () => {
    expect(compareGrnRead(read, { doNo: null, lines: [] })).toEqual({ totalQty: false, qtyPerLine: false });
  });
});

describe('copiedFromExamples', () => {
  const examples = grnExamplesText([{ corrected: null, extracted: { doNo: 'DO-99999', lines: [line('OLD-ITEM', 1)] } }]);
  test('counts a code that is in an example and not in the plain read', () => {
    expect(copiedFromExamples({ ...read, lines: [line('OLD-ITEM', 2)] }, read, examples)).toBe(1);
  });
  test('a code the plain read also has, or one not in any example, is not a copy', () => {
    expect(copiedFromExamples({ ...read, lines: [line('SF9050', 2), line('NEW-ITEM', 3)] }, read, examples)).toBe(0);
  });
});

test('sameRead looks at numbers, codes and quantities, not wording', () => {
  expect(sameRead(read, { ...read, supplierName: 'A SDN BHD' })).toBe(true);
  expect(sameRead(read, { ...read, lines: [line('SF9050', 2), line('CH9015', 4)] })).toBe(false);
});

test('no past reads means no examples text', () => {
  expect(grnExamplesText([])).toBe('');
});

test('a failed read says why without repeating what the document says', () => {
  expect(failureReason({ errorMsg: 'Anthropic 401: {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}' })).toBe('HTTP 401 authentication_error');
  expect(failureReason({ errorMsg: 'Anthropic 400: {"error":{"type":"invalid_request_error","message":"Your credit balance is too low"}}' })).toBe('HTTP 400 invalid_request_error (credit balance)');
  expect(failureReason({ errorMsg: 'Claude returned invalid JSON: Unexpected token. Raw: ACME SDN BHD DO-1' })).toBe('Claude returned invalid JSON');
  expect(failureReason({ errorMsg: null, timedOut: true })).toBe('timed out');
});
