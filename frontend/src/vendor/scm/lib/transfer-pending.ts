/** Owner 2026-12-15: the one sentence every "Transfer not received" marker carries. */
export function transferPendingSentence(transferNo: string): string {
  return `Stock transfer ${transferNo} is not acknowledged yet, so the goods may still be on the way to the warehouse.`;
}
