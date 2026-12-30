// Scoring for the delivery-order examples A/B (scripts/ab-grn-examples.mjs). Pure, so a test can pin it.

const norm = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const qtyOf = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const linesOf = (read) => (Array.isArray(read?.lines) ? read.lines : []);
const sorted = (list) => list.map(qtyOf).filter((q) => q > 0).sort((a, b) => a - b).join(',');

/** One read against the goods receipt the staff posted from it. */
export function compareGrnRead(read, truth) {
  const lines = linesOf(read);
  const out = {
    totalQty: lines.reduce((s, l) => s + qtyOf(l.qty), 0) === truth.lines.reduce((s, l) => s + qtyOf(l.qty), 0),
    qtyPerLine: sorted(lines.map((l) => l.qty)) === sorted(truth.lines.map((l) => l.qty)),
  };
  if (norm(truth.doNo)) out.doNo = norm(read?.doNo) === norm(truth.doNo);
  return out;
}

const values = (read) => new Set([read?.doNo, read?.poNo, ...linesOf(read).flatMap((l) => [l.itemCode, l.barcode, l.poNo])]
  .map(norm).filter((v) => v.length >= 5));

/** Numbers and codes the read took from an example: in the examples, and absent from the read made without them. */
export function copiedFromExamples(withExamples, without, examplesText) {
  const plain = values(without);
  const examples = norm(examplesText);
  return [...values(withExamples)].filter((v) => !plain.has(v) && examples.includes(v)).length;
}

/** Same document number, order numbers, codes and quantities, line by line. */
export function sameRead(a, b) {
  const key = (r) => JSON.stringify([norm(r?.doNo), norm(r?.poNo), linesOf(r).map((l) => [norm(l.itemCode), norm(l.poNo), qtyOf(l.qty)])]);
  return key(a) === key(b);
}
