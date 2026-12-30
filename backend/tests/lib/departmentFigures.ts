/* eslint-disable @typescript-eslint/no-explicit-any -- the routes' JSON, read as the page reads it */
type Get = (path: string) => Promise<{ status: number; body: any }>;

const BLOCKS = [
  ['tradingIncome', 'tradingIncomeSen'], ['costOfSales', 'costOfSalesSen'], ['otherIncome', 'otherIncomeSen'], ['expenses', 'expensesSen'], ['taxation', 'taxationSen'],
] as const;
const nodesOf = (ns: any[]): any[] => ns.flatMap((n) => [n, ...nodesOf(n.children ?? [])]);
const keysUnder = (n: any): string[] => (n.kind === 'account' ? [n.key ?? n.code] : (n.children ?? []).flatMap(keysUnder));
const added = (lines: any[]): number => lines.reduce((x, l) => x + l.sen, 0);

/** Opens every figure of an All departments page (`all`, its reply) at the lines' door, each column's and the Total's, a block's
    own total too. `wrong` names each whose lines do not add up to it; a Total's must also add up to each column, department by
    department, unless an estimate is among them (one line an account and month, whichever departments it is of). */
export async function openAll(get: Get, door: string, all: any, range: string): Promise<{ opened: number; wrong: string[] }> {
  const wrong: string[] = [];
  let opened = 0;
  const columns: string[] = all.columns.map((c: any) => c.key);
  for (const [block, total] of BLOCKS) {
    const whole = { kind: 'category', id: 'total', children: all.blocks[block], cells: Object.fromEntries([...columns, 'total'].map((k) => [k, all.totals[k][total]])) };
    for (const n of [...nodesOf(all.blocks[block]), ...(all.blocks[block].length > 0 ? [whole] : [])]) {
      const read = async (d: string, cell: number): Promise<any[]> => {
        const { body } = await get(`${door}?view=all&d=${d}&dbasis=${all.basis}&block=${block}&keys=${encodeURIComponent(keysUnder(n).join(','))}${range}`);
        opened += 1;
        const lines: any[] = body.lines ?? [];
        if (body.totalSen !== cell || added(lines) !== cell) wrong.push(`${block} ${n.id} ${d}: ${cell}, its lines ${body.error ?? body.totalSen}`);
        return lines;
      };
      const lines = await read('all', n.cells?.total ?? 0);
      const byDept = !lines.some((l) => l.source === 'estimate');
      for (const d of columns) {
        const cell = n.cells?.[d] ?? 0;
        const mine = added(lines.filter((l) => l.dept === d));
        if (byDept && mine !== cell) wrong.push(`${block} ${n.id} Total, the lines of ${d}: ${cell}, not ${mine}`);
        if (cell !== 0) await read(d, cell);
      }
    }
  }
  return { opened, wrong };
}
