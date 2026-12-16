import { useState } from 'react';
import { COMPANY } from './pdf-common';
import { dsUrl, useDsMarkPrinted, type DsTag } from './dead-stock-queries';
import { todayMyt } from './dates';
import { authedFetch } from './authed-fetch';
import { writeFailedAs } from './mutation-error';

/** Print the stickers of `tags` outside React Query (the SA / ST forms): makes the PDF, then stamps them printed. */
export async function printDsStickers(tags: readonly DsTag[]): Promise<void> {
  const live = tags.filter((t) => t.status !== 'VOID' && t.status !== 'SHIPPED');
  if (!live.length) return;
  const { generateDsStickersPdf, stickerCompanyName } = await import('./ds-sticker-pdf');
  const company = stickerCompanyName(COMPANY.name);
  await generateDsStickersPdf(live.map((t) => ({
    dsNo: t.dsNo, companyName: company, itemCode: t.itemCode, productName: t.productName, category: t.category,
    variantKey: t.variantKey, warehouseCode: t.warehouseCode, rackLabel: t.rackLabel, date: todayMyt(), url: dsUrl(t.dsNo),
    setSeq: t.setSeq, setSize: t.setSize, setCodes: t.setCodes, pcs: t.bulk ? t.freeQty + t.matchedQty : null,
  })), 'preview');
  await authedFetch('/dead-stock/tags/printed', { method: 'POST', body: JSON.stringify({ dsNos: [...new Set(live.map((t) => t.dsNo))] }) });
}

/** Print the stickers of `tags` (one page each) and stamp them printed. */
export function useDsPrint(): { print: (tags: readonly DsTag[]) => Promise<void>; busy: boolean } {
  const mark = useDsMarkPrinted();
  const [busy, setBusy] = useState(false);
  const print = async (tags: readonly DsTag[]) => {
    const live = tags.filter((t) => t.status !== 'VOID' && t.status !== 'SHIPPED');
    if (!live.length) return;
    setBusy(true);
    try {
      const { generateDsStickersPdf, stickerCompanyName } = await import('./ds-sticker-pdf');
      const company = stickerCompanyName(COMPANY.name);
      await generateDsStickersPdf(live.map((t) => ({
        dsNo: t.dsNo, companyName: company, itemCode: t.itemCode, productName: t.productName, category: t.category,
        variantKey: t.variantKey, warehouseCode: t.warehouseCode, rackLabel: t.rackLabel, date: todayMyt(), url: dsUrl(t.dsNo),
        setSeq: t.setSeq, setSize: t.setSize, setCodes: t.setCodes, pcs: t.bulk ? t.freeQty + t.matchedQty : null,
      })), 'preview');
      mark.mutate({ dsNos: [...new Set(live.map((t) => t.dsNo))] });
    } catch (e) {
      writeFailedAs('The stickers could not be made')(e);
    } finally {
      setBusy(false);
    }
  };
  return { print, busy };
}
