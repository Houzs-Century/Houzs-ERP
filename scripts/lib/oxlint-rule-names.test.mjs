import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ratchetRule } from './oxlint-rule-names.mjs';

test('an Oxlint code maps to the name the ceilings are keyed by', () => {
  assert.equal(ratchetRule('typescript(no-explicit-any)'), '@typescript-eslint/no-explicit-any');
  assert.equal(ratchetRule('houzs(no-prose-comments)'), 'houzs/no-prose-comments');
  assert.equal(ratchetRule('houzs(no-restricted-syntax)'), 'no-restricted-syntax');
  assert.equal(ratchetRule('eslint(no-restricted-globals)'), 'no-restricted-globals');
  assert.equal(ratchetRule('react(rules-of-hooks)'), 'react-hooks/rules-of-hooks');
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
