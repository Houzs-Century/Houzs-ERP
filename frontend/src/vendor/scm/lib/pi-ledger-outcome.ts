/** `stale`: the ledger still shows the invoice as it was before this change. */
export type PiLedgerOutcome =
  | { posted: true; status: 'posted' | 'already_posted'; jeNo: string }
  | { posted: false; status: string; reason: string | null; stale?: boolean };

const NOT_POSTED_WHY: Record<string, string> = {
  zero_total: 'the invoice total is zero.',
  group_unbound: 'a product group on it has no purchase account set.',
  line_ungrouped: 'a line on it has no product group.',
  no_lines: 'it has no lines.',
  invoice_not_found: 'the invoice could not be read back.',
};

/** Why the ledger does not have this invoice as it stands, or null when there is nothing to say. */
export function piLedgerReason(ledger: PiLedgerOutcome | undefined): string | null {
  if (!ledger || ledger.posted || ledger.status === 'migrated_source') return null;
  const raw = ledger.reason?.trim() || NOT_POSTED_WHY[ledger.status] || `the journal could not be written (${ledger.status}).`;
  return /[.!?]$/.test(raw) ? raw : `${raw}.`;
}

export function piLedgerGap(ledger: PiLedgerOutcome | undefined): string | null {
  const why = piLedgerReason(ledger);
  if (!why) return null;
  if (ledger && !ledger.posted && ledger.stale) {
    return `the ledger still shows this invoice as it was before this change: ${why} Tell finance — the ledger needs this change once that is fixed.`;
  }
  return `the AP liability is NOT in the ledger yet: ${why} Tell finance — this invoice still needs its AP journal once that is fixed.`;
}

export function piCreatedAndPostedSentence(ledger: PiLedgerOutcome | undefined): string {
  if (!ledger) return 'Created + posted. Open it to check its AP journal entry.';
  if (ledger.posted) return `Created + posted — AP liability recorded (${ledger.jeNo}).`;
  if (ledger.status === 'migrated_source') return 'Created + posted — no journal written here: AutoCount already booked this payable.';
  return `Created, but ${piLedgerGap(ledger)}`;
}
