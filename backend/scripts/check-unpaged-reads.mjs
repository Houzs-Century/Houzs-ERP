#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareCeilings, riskOf, scanReads, selfTest } from './lib/unpaged-read-scan.mjs';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(BACKEND, '..');
const DATA_REL = 'backend/scripts/data/unpaged-read-baseline.json';
const DATA = join(REPO, DATA_REL);
const MIN_READS = 1000;

const { _README, smallTables, documentKeys, lookupKeys, orderKeys, ceilings } = JSON.parse(readFileSync(DATA, 'utf8'));
const rules = { smallTables, documentKeys, lookupKeys, orderKeys };

const broken = selfTest(rules);
if (broken.length > 0) {
  console.error('The matcher does not recognise its own examples, so it cannot judge the code:');
  for (const b of broken) console.error(`  ${b}`);
  process.exit(1);
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') yield* walk(full); } else if (name.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(name)) yield full;
  }
}

const kinds = {};
const actual = {};
const sites = [];
for (const file of walk(join(BACKEND, 'src'))) {
  const rel = relative(REPO, file).split(sep).join('/');
  for (const read of scanReads(readFileSync(file, 'utf8'), rel)) {
    kinds[read.kind] = (kinds[read.kind] ?? 0) + 1;
    const risk = riskOf(read, rules);
    if (!risk) continue;
    sites.push({ file: rel, line: read.line, table: read.table, risk });
    actual[rel] = { ...actual[rel], [risk]: (actual[rel]?.[risk] ?? 0) + 1 };
  }
}

const total = Object.values(kinds).reduce((a, n) => a + n, 0);
if (total < MIN_READS) {
  console.error(`Only ${total} database reads found. The scan is not seeing the code.`);
  process.exit(1);
}
const count = (risk) => sites.filter((s) => s.risk === risk).length;
console.log(`database calls scanned: ${total} (${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')})`);
console.log(`  unpaged, held at their ceiling  : ${count('unpaged')}`);
console.log(`  paged without a unique order    : ${count('unordered')}`);
if (process.argv.includes('--list')) for (const s of sites) console.log(`  ${s.risk}  ${s.file}:${s.line}  ${s.table}`);

const { grown, slack } = compareCeilings(actual, ceilings);

if (process.argv.includes('--update')) {
  const next = {};
  for (const file of Object.keys(actual).sort()) {
    const row = {};
    for (const risk of ['unpaged', 'unordered']) {
      const n = Math.min(actual[file][risk] ?? 0, ceilings[file]?.[risk] ?? 0);
      if (n > 0) row[risk] = n;
    }
    if (Object.keys(row).length > 0) next[file] = row;
  }
  writeFileSync(DATA, `${JSON.stringify({ _README, smallTables, documentKeys, lookupKeys, orderKeys, ceilings: next }, null, 2)}\n`);
  console.log(`Lowered ${slack.length} ceiling(s). A ceiling is never raised here.`);
}

function raisedSinceMain() {
  let text;
  try {
    const base = execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    text = execFileSync('git', ['show', `${base}:${DATA_REL}`], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    console.log('  (no earlier baseline to compare with)');
    return [];
  }
  return compareCeilings(ceilings, JSON.parse(text).ceilings).grown;
}
const raised = raisedSinceMain();

if (grown.length > 0) {
  console.error('\nA NEW READ CAN LOSE ROWS. The database answers at most 1,000 rows and gives no error.\n');
  for (const g of grown) {
    console.error(`  ${g.file}  ${g.risk} ${g.was} -> ${g.now}`);
    for (const s of sites.filter((x) => x.file === g.file && x.risk === g.risk)) console.error(`      line ${s.line}  ${s.table}`);
  }
  console.error('\nUse readAll / readAllIn from scm/lib/paginate-all.ts and end the order with a unique column:');
  console.error("    const { data, error } = await readAll((from, to) => sb.from('t').select('a').order('id').range(from, to));");
  console.error(`A table that cannot grow goes in smallTables in ${DATA_REL}, with the reason.`);
}
if (raised.length > 0) {
  console.error(`\nA ceiling in ${DATA_REL} was raised. It may only fall:`);
  for (const r of raised) console.error(`  ${r.file}  ${r.risk} ${r.was} -> ${r.now}`);
}
if (slack.length > 0 && !process.argv.includes('--update')) {
  console.log(`\n${slack.length} ceiling(s) can come down: node backend/scripts/check-unpaged-reads.mjs --update`);
}
process.exit(grown.length > 0 || raised.length > 0 ? 1 : 0);
