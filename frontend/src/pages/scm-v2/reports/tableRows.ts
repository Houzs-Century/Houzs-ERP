// ----------------------------------------------------------------------------
// tableRows — the rows of a Finance report's table as its layout knows them, for the
// dragging (layoutDrop.ts; owner 2026-12-28): a grid's tree (the Forecast P&L, a
// department's page) and a statement's lines (the P&L, the Balance Sheet, the Cash Flow).
// An id says what a row is: `acc:` and the account's key, with its direction before it on
// the Cash Flow; a block's own before that where two blocks could print the same one. A
// key that is its account's code and more is one of the rows the account is printed as.
// ----------------------------------------------------------------------------

import { isRebateKey } from '../../../vendor/shared/forecast-rebates';
import { nameWithoutCode, type Flow } from '../../../vendor/scm/lib/report-layout';
import type { GridRow } from './FinanceGrid';
import { UNASSIGNED, heldRow, type LaidRow, type TableRow } from './layoutDrop';
import type { StatementLine } from './statementColumns';

const isPart = (key: string, code: string): boolean => key.startsWith(`${code}:`);

/** A grid's rows, each group's under it. `codeOf`: the account, or the supplier's rebate by its key, a row prints. */
export function gridRows(rows: readonly GridRow[], codeOf: (id: string) => string | null): TableRow[] {
  const walk = (list: readonly GridRow[], depth: number, block: string | null): TableRow[] => list.flatMap((r) => {
    const code = r.kids ? null : codeOf(r.id);
    const node = block !== null && r.id.startsWith(`${block}:`) ? r.id.slice(block.length + 1) : r.id;
    return [{ id: r.id, depth, label: r.label, node, line: code === null ? null : { code, flow: null, part: false } }, ...walk(r.kids ?? [], depth + 1, block ?? r.id)];
  });
  return walk(rows, 0, null);
}
/** A grid's rows, each that can be dragged by its name saying so. */
export const withGrips = (rows: readonly GridRow[], laid: ReadonlyMap<string, LaidRow>): GridRow[] =>
  rows.map((r) => ({ ...r, ...(heldRow(laid, r.id) ? { moves: true as const } : {}), ...(r.kids ? { kids: withGrips(r.kids, laid) } : {}) }));

const BLOCK_BEFORE = /^[a-z]+\|/i;
const ACCOUNT = /^(?:(in|out|net):)?acc:(.+)$/;
const HEADING = /^(in|out|net):grp:(.+):[^:]+$/;
const flowOf = (said: string | undefined): Flow | null => (said === 'in' || said === 'out' || said === 'net' ? said : null);

/** A statement's lines, every one of them, folded or not. */
export const statementRows = (lines: readonly StatementLine[]): TableRow[] => lines.map((l) => {
  const row = (node: string, line: TableRow['line']): TableRow => ({ id: l.id, depth: l.depth, label: nameWithoutCode(l.label, l.code), node, line });
  if (l.depth === 0) return row(l.id.replace(/^blk:/, ''), null);
  if (l.kind === 'unassigned') return row(UNASSIGNED, null);
  const node = l.id.replace(BLOCK_BEFORE, '');
  const heading = HEADING.exec(node);
  if (heading) return row(node, { code: heading[2]!, flow: flowOf(heading[1]), part: true });
  const account = l.kind === 'row' && l.code ? ACCOUNT.exec(node) : null;
  if (account) return row(node, { code: l.code!, flow: flowOf(account[1]), part: isPart(account[2]!, l.code!) });
  return row(node, l.kind === 'row' && isRebateKey(node) ? { code: node, flow: null, part: false } : null);
});

/** The id a statement's row is dropped on by: a total's is `total:` and its group's or its block's. */
export const dropId = (l: Pick<StatementLine, 'id'> & { totalOf?: string }): string => {
  if (l.totalOf) return `total:${l.totalOf}`;
  return l.id.startsWith('tot:') ? `total:blk:${l.id.slice('tot:'.length)}` : l.id;
};
