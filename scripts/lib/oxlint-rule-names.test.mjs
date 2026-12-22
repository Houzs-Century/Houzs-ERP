import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sharedConfig, sharedRules } from '../eslint/houzs-lint-rules.mjs';
import { disableName, ratchetRule } from './oxlint-rule-names.mjs';

test('an Oxlint code maps to the name the ceilings are keyed by', () => {
  assert.equal(ratchetRule('typescript(no-explicit-any)'), '@typescript-eslint/no-explicit-any');
  assert.equal(ratchetRule('houzs(no-prose-comments)'), 'houzs/no-prose-comments');
  assert.equal(ratchetRule('houzs(no-restricted-syntax)'), 'no-restricted-syntax');
  assert.equal(ratchetRule('eslint(no-restricted-globals)'), 'no-restricted-globals');
  assert.equal(ratchetRule('react-hooks-js(rules-of-hooks)'), 'react-hooks-js/rules-of-hooks');
});

test('a finding with no rule, such as a syntax error, is fatal', () => {
  assert.equal(ratchetRule(undefined), '(fatal)');
  assert.equal(ratchetRule('Unexpected token'), '(fatal)');
});

test('every rule with a ceiling has a name Oxlint findings can map to', () => {
  const reachable = new Set(
    [
      'typescript(no-explicit-any)', 'typescript(no-floating-promises)', 'typescript(no-unnecessary-condition)',
      'houzs(no-prose-comments)', 'houzs(no-imperative-timers)', 'houzs(no-abbreviated-names)', 'houzs(no-restricted-syntax)',
    ].map(ratchetRule),
  );
  for (const app of ['backend', 'frontend']) {
    const { totals } = JSON.parse(readFileSync(new URL(`../../${app}/eslint-ratchet.json`, import.meta.url), 'utf8'));
    for (const rule of Object.keys(totals)) assert.ok(reachable.has(rule), `${app}: ${rule}`);
  }
});

const OXLINT = fileURLToPath(new URL('../../backend/node_modules/oxlint/bin/oxlint', import.meta.url));

function rulesReported(code) {
  const dir = mkdtempSync(join(tmpdir(), 'houzs-disable-name-'));
  try {
    const config = { ...sharedConfig, options: {}, plugins: ['typescript'], rules: sharedRules };
    writeFileSync(join(dir, 'oxlint.config.mjs'), `export default ${JSON.stringify(config)};`);
    writeFileSync(join(dir, 'a.ts'), code);
    const run = spawnSync(process.execPath, [OXLINT, '-c', 'oxlint.config.mjs', 'a.ts', '-f', 'json'], { cwd: dir, encoding: 'utf8' });
    return JSON.parse(run.stdout).diagnostics.map((d) => ratchetRule(d.code));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [key, code] of [
  ['no-restricted-syntax', 'export const a = 1 as never;'],
  ['@typescript-eslint/no-explicit-any', 'export const a: any = 1;'],
  ['houzs/no-imperative-timers', 'setInterval(() => {}, 5);'],
  ['houzs/no-abbreviated-names', 'export type RowVM = string;'],
]) {
  test(`the name printed for ${key} silences it in a disable comment`, () => {
    assert.deepEqual(rulesReported(code), [key]);
    assert.deepEqual(rulesReported(`// eslint-disable-next-line ${disableName(key)} -- test\n${code}`), []);
  });
}

test('an eslint-enable with the full name turns the rule back on', () => {
  const code = [
    '/* eslint-disable houzs/no-restricted-syntax -- test */',
    'export const a = 1 as never;',
    '/* eslint-enable houzs/no-restricted-syntax */',
    'export const b = 1 as never;',
  ].join('\n');
  assert.deepEqual(rulesReported(code), ['no-restricted-syntax']);
});
