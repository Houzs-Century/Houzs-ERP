import { useCallback, useState } from 'react';
import type { PackingListRow, PackingRegionRow, PackingScope } from '../lib/packing-list-queries';
import type { PdfAction } from '../lib/pdf-common';

export function usePackingPrint(date: string, scope: PackingScope) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(`The packing list could not be made. ${err instanceof Error ? err.message : ''}`.trim());
    } finally {
      setBusy(false);
    }
  }, []);

  const one = useCallback((list: PackingListRow, action: PdfAction) => {
    void run(async () => {
      const { generatePackingListPdf } = await import('../lib/packing-list-pdf');
      await generatePackingListPdf(list, { date, action, scope });
    });
  }, [date, scope, run]);

  const all = useCallback((lists: readonly PackingListRow[], action: PdfAction) => {
    void run(async () => {
      const { generatePackingListsPdf } = await import('../lib/packing-list-pdf');
      await generatePackingListsPdf(lists, { date, action, scope });
    });
  }, [date, scope, run]);

  const regions = useCallback((rows: readonly PackingRegionRow[], action: PdfAction) => {
    void run(async () => {
      const { generatePackingRegionsPdf } = await import('../lib/packing-list-pdf');
      await generatePackingRegionsPdf(rows, { date, action, scope });
    });
  }, [date, scope, run]);

  const customers = useCallback((rows: readonly PackingRegionRow[], action: PdfAction) => {
    void run(async () => {
      const { generatePackingCustomersPdf } = await import('../lib/packing-list-pdf');
      await generatePackingCustomersPdf(rows, { date, action, scope });
    });
  }, [date, scope, run]);

  return { busy, error, one, all, regions, customers };
}
