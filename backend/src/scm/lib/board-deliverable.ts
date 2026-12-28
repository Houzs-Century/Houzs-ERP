import type { LeftLine } from './postage-planning';
import { soDeliveredCounts } from './so-deliverable-remaining';

/** Σ delivered / Σ remaining per SO doc_no, and what is left of each line. */
export async function boardDeliverableByDoc(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client
  sb: any,
  docNos: string[],
): Promise<{ deliveredByDoc: Map<string, number>; remainingByDoc: Map<string, number>; leftLines: LeftLine[] }> {
  const deliveredByDoc = new Map<string, number>();
  const remainingByDoc = new Map<string, number>();
  const leftLines: LeftLine[] = [];
  for (const line of (await soDeliveredCounts(sb, docNos)).values()) {
    deliveredByDoc.set(line.docNo, (deliveredByDoc.get(line.docNo) ?? 0) + line.delivered);
    remainingByDoc.set(line.docNo, (remainingByDoc.get(line.docNo) ?? 0) + line.remaining);
    leftLines.push({ docNo: line.docNo, itemGroup: line.itemGroup, itemCode: line.itemCode, left: line.remaining });
  }
  return { deliveredByDoc, remainingByDoc, leftLines };
}
