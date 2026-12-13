import { useMemo } from 'react';
import { useConsignmentNoteDetail } from '../vendor/scm/lib/consignment-note-queries';
import { useConsignmentOrderDetail } from '../vendor/scm/lib/consignment-order-queries';
import { useLoanerDocLines } from '../vendor/scm/lib/loaner-queries';
import { authedFetch } from '../vendor/scm/lib/authed-fetch';
import { soCopyHeaderSeed, type SoCopyHeaderSeed } from './soCopyLines';
import {
  backLinkPairs, consignmentHeaderSource, consignmentSeedLines, consignmentSourceOf, linkedSoDocNos,
  type ConsignmentSeedLine, type LoanerSourceKind,
} from './consignmentToSo';

export type ConsignmentSoSeed = {
  docNo: string;
  header: SoCopyHeaderSeed;
  lines: ConsignmentSeedLine[];
  alreadyOn: string[];
};

/** The Consignment Note / Order a new Sales Order is made from (?fromConsignmentNote= / ?fromConsignmentOrder=), ready to seed the form. */
export function useConsignmentSoSeed(params: URLSearchParams) {
  const source = consignmentSourceOf(params);
  const cn = useConsignmentNoteDetail(source?.kind === 'cn' ? source.key : null);
  const co = useConsignmentOrderDetail(source?.kind === 'co' ? source.key : null);
  const links = useLoanerDocLines(source?.kind ?? 'cn', source?.key ?? null);
  const detail = source?.kind === 'cn'
    ? (cn.data ? { header: cn.data.deliveryOrder, items: cn.data.items, docNo: String(cn.data.deliveryOrder?.do_number ?? source.key) } : null)
    : (co.data ? { header: co.data.salesOrder, items: co.data.items, docNo: String(co.data.salesOrder?.doc_no ?? source?.key ?? '') } : null);
  const linkLines = links.data?.lines;
  const seed = useMemo<ConsignmentSoSeed | null>(() => {
    if (!source || !detail?.header || !linkLines) return null;
    const linkedIds = new Set(linkLines.filter((l) => l.soDocNo).map((l) => l.lineId));
    return {
      docNo: detail.docNo,
      header: soCopyHeaderSeed(consignmentHeaderSource(source.kind, detail.header)),
      lines: consignmentSeedLines(detail.items, linkedIds),
      alreadyOn: linkedSoDocNos(linkLines),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the loaded documents change, not on every render's fresh objects
  }, [source?.kind, source?.key, cn.data, co.data, linkLines]);
  const error = cn.error ?? co.error ?? links.error ?? null;
  return { source, seed, error };
}

/**
 * After the Sales Order is saved: link each loaner line it was seeded from to the
 * new SO line, so the CN / CO, the SO and the Relationship Map all show the
 * pair. Returns the item codes whose link failed.
 */
export async function backLinkLoanerLines(
  source: { kind: LoanerSourceKind; key: string },
  soDocNo: string,
  savedDraftLines: ReadonlyArray<{ itemCode: string; loanerLineId?: string | null }>,
): Promise<string[]> {
  if (!savedDraftLines.some((l) => l.loanerLineId)) return [];
  const failed: string[] = [];
  let savedItems: Array<{ id: string; item_code: string }>;
  try {
    savedItems = (await authedFetch<{ items: Array<{ id: string; item_code: string }> }>(`/mfg-sales-orders/${encodeURIComponent(soDocNo)}`)).items;
  } catch {
    return savedDraftLines.filter((l) => l.loanerLineId).map((l) => l.itemCode);
  }
  const base = source.kind === 'cn' ? '/consignment-notes' : '/consignment-orders';
  const pairs = backLinkPairs(savedDraftLines, savedItems);
  const paired = new Set(pairs.map((p) => p.loanerLineId));
  for (const l of savedDraftLines) if (l.loanerLineId && !paired.has(l.loanerLineId)) failed.push(l.itemCode);
  for (const p of pairs) {
    try {
      await authedFetch(`${base}/${encodeURIComponent(source.key)}/items/${encodeURIComponent(p.loanerLineId)}/so-link`, {
        method: 'PUT', body: JSON.stringify({ soItemId: p.soItemId }),
      });
    } catch {
      failed.push(savedDraftLines.find((l) => l.loanerLineId === p.loanerLineId)?.itemCode ?? p.loanerLineId);
    }
  }
  return failed;
}
