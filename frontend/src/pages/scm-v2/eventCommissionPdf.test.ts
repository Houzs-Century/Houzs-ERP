import { describe, expect, test, vi } from 'vitest';
import type { EcBlock, EcRow, EcSection } from './eventCommissionExport';
import { generateEcPdf } from './eventCommissionPdf';

const printed = vi.hoisted(() => ({ pages: [] as string[][] }));
vi.mock('../../vendor/scm/lib/pdf-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/pdf-common')>()),
  deliverPdf: (doc: { internal: { pages: unknown } }) => {
    printed.pages = (doc.internal.pages as Array<string[] | null>).slice(1)
      .map((ops) => (ops ?? []).flatMap((op) => [...op.matchAll(/\(((?:\\.|[^)\\])*)\) Tj/g)].map((m) => m[1]!.replace(/\\([()\\])/g, '$1'))));
  },
}));

const block = (title: string, lines: number, over: Partial<EcBlock> = {}): EcBlock => ({
  title, note: null,
  columns: [{ label: 'Order', format: 'text', align: 'left', sums: false }, { label: 'Amount', format: 'money', align: 'right', sums: true }],
  rows: [
    ...Array.from({ length: lines }, (_, i): EcRow => ({ kind: 'row', cells: [`${title} line ${i + 1}`, 10] })),
    { kind: 'total', cells: [`Total of ${title}`, lines * 10] },
  ],
  ...over,
});
const print = async (sections: EcSection[]): Promise<string[][]> => {
  await generateEcPdf(sections, { title: 'COMMISSION', meta: [], subtitle: 'How it is paid', fileName: 'c.pdf' });
  return printed.pages;
};
const person = (blocks: EcBlock[]): EcSection => ({ heading: 'Staff A', newPage: true, blocks, notes: [] });
const pageOf = (pages: string[][], words: string): number => pages.findIndex((page) => page.includes(words));
const linesOn = (pages: string[][], page: number, title: string): number => pages[page]!.filter((t) => t.startsWith(`${title} line `)).length;

describe('the commission PDF keeps a table together at the foot of a page', () => {
  test('a table that would leave only its last rows on the next page moves there whole, under its title', async () => {
    const seen = new Set<string>();
    for (let orders = 1; orders <= 34; orders += 1) {
      const pages = await print([person([block('Orders', orders), block('KPI items', 6)])]);
      const title = pageOf(pages, 'KPI items');
      const total = pageOf(pages, 'Total of KPI items');
      expect([orders, linesOn(pages, total, 'KPI items')]).toEqual([orders, 6]);
      expect([orders, title]).toEqual([orders, total]);
      seen.add(total === pageOf(pages, 'Total of Orders') ? 'same page' : 'moved');
    }
    expect([...seen].sort()).toEqual(['moved', 'same page']);
  });

  test('a table longer than a page never ends on a page with its total alone', async () => {
    for (let orders = 24; orders <= 70; orders += 1) {
      const pages = await print([person([block('Orders', orders)])]);
      const total = pageOf(pages, 'Total of Orders');
      expect([orders, linesOn(pages, total, 'Orders') >= 3]).toEqual([orders, true]);
      const everyLine = pages.flatMap((_, i) => pages[i]!.filter((t) => t.startsWith('Orders line ')));
      expect(new Set(everyLine).size).toBe(orders);
      expect(everyLine).toHaveLength(orders);
    }
  });

  test("every page that is a salesperson's says so once, and no other page does", async () => {
    const summary: EcSection = { heading: null, newPage: false, blocks: [block('Summary', 60)], notes: ['How the month is paid.'] };
    for (const orders of [5, 20, 26, 31, 90]) {
      const pages = await print([summary, { ...person([block('Orders', orders), block('KPI items', 6)]), notes: Array.from({ length: 12 }, (_, i) => `Note ${i + 1}`) }]);
      const first = pageOf(pages, 'Orders');
      expect(first).toBeGreaterThan(0);
      expect([orders, pages.map((page) => page.filter((t) => t === 'Staff A').length)]).toEqual([orders, pages.map((_, i) => (i >= first ? 1 : 0))]);
    }
  });

  test.each([[1, 30], [1, 300], [1, 2000], [3, 120], [3, 700]])('%i long lines of %i order numbers over the total print in full, the total under the last of them', async (lines, perLine) => {
    const numbers = Array.from({ length: lines }, (_, l) => Array.from({ length: perLine }, (_n, i) => `SO-${l + 1}${String(i).padStart(4, '0')}`));
    const items: EcBlock = { ...block('KPI items', 0), rows: [...numbers.map((list): EcRow => ({ kind: 'row', cells: [list.join(', '), 10] })), { kind: 'total', cells: ['Total KPI', lines * 10] }] };
    for (const orders of [2, 12, 18, 24]) {
      const printedPages = await print([person([block('Orders', orders), items])]);
      const pages = printedPages.map((page) => page.flatMap((t) => t.match(/SO-\d{5}|Total KPI/g) ?? []));
      expect([orders, pages[pageOf(printedPages, 'KPI items')]!.includes(numbers[0]![0]!)]).toEqual([orders, true]);
      expect(pages.flat()).toEqual([...numbers.flat(), 'Total KPI']);
      const last = pages.find((page) => page.includes('Total KPI'))!;
      expect([orders, last.at(-2)]).toEqual([orders, numbers.at(-1)!.at(-1)]);
    }
  });
});
