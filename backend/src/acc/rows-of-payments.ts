import { PAGE, chunkIn, chunkSizeForUrl, type PageResult } from '../scm/lib/paginate-all';

type PaymentRow = { payment_source: string; payment_id: string };
/** The payments one request asks about; null asks for every row of the company. */
export type AskedPayments = { source: string; ids: string[] } | null;

/** The rows a small table of taken payments holds for these payments. By id that is one request per 200 payments
    (2026-12-31: 3,320 such requests in ten hours to two tables of 22 and 28 rows), so a list that needs several requests
    reads the company's rows in one first, and asks by id only when they fill a page. The rows and their order (source,
    batch of ids, row id) are the same either way: acc/money-at-company hands out swipes in that order.
    `read` must filter on the company, on `only` when it is given, order by id and take the range. */
export async function rowsOfPayments<T extends PaymentRow>(
  payments: ReadonlyArray<{ source: string; id: string }>,
  read: (only: AskedPayments, from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<PageResult<T>> {
  const idsBySource = new Map<string, Set<string>>();
  for (const p of payments) {
    const ids = idsBySource.get(p.source) ?? new Set<string>();
    ids.add(String(p.id));
    idsBySource.set(p.source, ids);
  }
  const batches = [...idsBySource].flatMap(([source, set]) => {
    const ids = [...set];
    const size = chunkSizeForUrl(ids);
    return Array.from({ length: Math.ceil(ids.length / size) }, (_, i) => ({ source, ids: ids.slice(i * size, (i + 1) * size) }));
  });

  if (batches.length > 1) {
    const { data, error } = await read(null, 0, PAGE - 1);
    if (error) return { data: null, error };
    const all = data ?? [];
    if (all.length < PAGE) {
      const rows = batches.flatMap(({ source, ids }) => {
        const asked = new Set(ids);
        return all.filter((r) => String(r.payment_source) === source && asked.has(String(r.payment_id)));
      });
      return { data: rows, error: null };
    }
  }

  const reads = await Promise.all([...idsBySource].map(([source, ids]) =>
    chunkIn<T>([...ids], (batch, from, to) => read({ source, ids: batch }, from, to))));
  const bad = reads.find((r) => r.error);
  return bad ? { data: null, error: bad.error } : { data: reads.flatMap((r) => r.data), error: null };
}
