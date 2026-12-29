import { resolveJournalRefs, type JournalDocument } from './journal-refs';

type Db = any;

/** The document one entry opens, or null when it has none to open. */
export async function resolveJournalDocument(
  sb: Db, companyId: number, sourceType: string | null, sourceDocNo: string | null,
): Promise<{ ok: true; document: JournalDocument | null } | { ok: false; reason: string }> {
  const r = await resolveJournalRefs(sb, companyId, [{ jeNo: '', sourceType, sourceDocNo }]);
  return r.ok ? { ok: true, document: r.refs.get('')?.document ?? null } : r;
}
