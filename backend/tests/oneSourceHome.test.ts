import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';

/* Owner rule 2026-12-09: where a line's goods come from is ONE answer on every
   screen. A DO line's source is resolveDoSourceChains (do-line-source.ts); an SO
   line's is the shipped chains plus the MRP READY projection. These scans stop a
   screen from working out its own source again, the way the DO screens did when
   they named the PO an SO line was bought on (2990-DO-2612-021). */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const BACKEND = join(HERE, '..', 'src');
const FRONTEND = join(HERE, '..', '..', 'frontend', 'src');
const SHARED = join(HERE, '..', '..', 'shared', 'src');

function walk(dir: string, exts: readonly string[], out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e)) && !name.includes('.test.')) out.push(full);
  }
  return out;
}

const rel = (root: string, f: string) => relative(root, f).split('\\').join('/');
const EMITS_SOURCE = /\bsource_pos\b|\bsource_chains\b/;
const BOUND_PO = /\b(resolveExpectedBatchBySoItem|receivedBoundPosBySoItem|preferReceivedBoundPo)\b/;

const SOURCE_MODULES = /from '[./]*(?:lib\/)?(do-line-source|do-line-worked-out-sources|do-list-rows|source-po-trace|stock-source-chain)'/;

/** The modules that answer "where did it come from" for a screen. None may fall
 *  back to the PO an SO line was bought on. */
const DISPLAY_SOURCE_FILES = [
  'scm/lib/do-line-source.ts',
  'scm/lib/do-line-worked-out-sources.ts',
  'scm/lib/do-list-rows.ts',
  'scm/lib/stock-source-chain.ts',
];

/** Every backend file that puts a source on a response today. A new one must
 *  read it from the shared modules above, then be listed here. */
const BACKEND_EMITTERS = [
  'scm/lib/do-detail-sources.ts',
  'scm/lib/do-line-worked-out-sources.ts',
  'scm/lib/do-list-rows.ts',
  'scm/lib/do-shipped-from-stamp.ts',
  'scm/routes/delivery-orders-mfg.ts',
  'scm/routes/mfg-sales-orders.ts',
  'scm/routes/sales-invoices.ts',
  'scm/routes/stock-takes.ts',
  'scm/routes/trips.ts',
];

/** Every frontend file that reads a source field. A new screen draws it with
 *  SourceChainChips / SoSourceChips / SourcePosRowMobile, then is listed here. */
const FRONTEND_READERS = [
  'components/DocumentLinesExpansion.tsx',
  'components/SoSourceChips.tsx',
  'lib/columnDescriptions.ts',
  'lib/soLineSource.ts',
  'mobile/MobileModuleDetail.tsx',
  'mobile/MobileSODetail.tsx',
  'pages/scm-v2/DeliveryOrderDetailV2.tsx',
  'pages/scm-v2/MfgDeliveryOrdersListV2.tsx',
  'pages/scm-v2/MfgSalesOrdersListV2.tsx',
  'pages/scm-v2/SalesInvoicesListV2.tsx',
  'pages/scm-v2/SalesOrderDetail.tsx',
  'pages/scm-v2/SalesOrderDetailV2.tsx',
  'pages/scm-v2/StockTakeDetail.tsx',
  'vendor/scm/lib/do-line-sources.ts',
  'vendor/scm/lib/stock-queries.ts',
];

/** The readers both apps bundle from shared/ (the DO PDF renderer and its source chain, shared with the Worker's get_pdf). */
const SHARED_READERS = [
  'lib/do-line-facts.ts',
  'lib/sourceChain.ts',
  'vendor/scm/lib/delivery-order-pdf-render.ts',
];

describe('one home for a line source', () => {
  const backendFiles = walk(BACKEND, ['.ts']);

  test('no display source module falls back to the PO an SO line was bought on', () => {
    const offenders = DISPLAY_SOURCE_FILES.filter((f) => BOUND_PO.test(readFileSync(join(BACKEND, f), 'utf8')));
    expect(offenders).toEqual([]);
  });

  test('a DO line source is read only through resolveDoSourceChains', () => {
    const direct = backendFiles
      .filter((f) => /\bresolveDoLineSourceChains\(/.test(readFileSync(f, 'utf8')))
      .map((f) => rel(BACKEND, f))
      .filter((f) => f !== 'scm/lib/stock-source-chain.ts' && f !== 'scm/lib/do-line-source.ts');
    expect(direct).toEqual([]);
  });

  test('every backend file that emits a source reads it from the shared modules, and is known', () => {
    const emitters = backendFiles.filter((f) => EMITS_SOURCE.test(readFileSync(f, 'utf8'))).map((f) => rel(BACKEND, f)).sort();
    expect(emitters).toEqual([...BACKEND_EMITTERS].sort());
    const unshared = emitters.filter((f) => !SOURCE_MODULES.test(readFileSync(join(BACKEND, f), 'utf8')));
    expect(unshared).toEqual([]);
  });

  test('every frontend file that reads a source is known', () => {
    const readers = walk(FRONTEND, ['.ts', '.tsx'])
      .filter((f) => /\bsource_pos\b|\bsource_chains\b|\bsourceChains\b/.test(readFileSync(f, 'utf8')))
      .map((f) => rel(FRONTEND, f))
      .sort();
    expect(readers).toEqual([...FRONTEND_READERS].sort());
  });

  test('every shared file that reads a source is known', () => {
    const readers = walk(SHARED, ['.ts', '.tsx'])
      .filter((f) => /\bsource_pos\b|\bsource_chains\b|\bsourceChains\b/.test(readFileSync(f, 'utf8')))
      .map((f) => rel(SHARED, f))
      .sort();
    expect(readers).toEqual([...SHARED_READERS].sort());
  });
});
