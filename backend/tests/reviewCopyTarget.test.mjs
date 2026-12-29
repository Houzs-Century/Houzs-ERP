import assert from 'node:assert/strict';
import { test } from 'vitest';
import { verifyPassword } from '../src/services/auth';
import {
  adminTarget, appPasswordHash, deniedRefs, scramVerifier, scrub, serviceKeyFor,
} from '../scripts/lib/review-copy-target.mjs';

const REVIEW = 'abcdefghijklmnopqrst';
const denied = deniedRefs();
const pooler = (ref) => `postgres://postgres.${ref}:pw@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres`;

test('production and staging are on the deny list, read from the repo', () => {
  assert.equal(denied.length, 2);
  assert.throws(() => deniedRefs('', () => 'nothing here'), /refusing/);
  assert.ok(deniedRefs(` ${REVIEW} `).includes(REVIEW));
});

test('only the named project is accepted, and never a denied one', () => {
  assert.equal(adminTarget(pooler(REVIEW), REVIEW, denied).pooler, true);
  assert.equal(adminTarget(`postgres://postgres:pw@db.${REVIEW}.supabase.co/postgres`, REVIEW, denied).pooler, false);
  for (const bad of denied) {
    assert.throws(() => adminTarget(pooler(bad), bad, denied), /production or staging/);
    assert.throws(() => adminTarget(pooler(bad), REVIEW, denied), /production or staging/);
    assert.throws(() => adminTarget(`${pooler(REVIEW)}?sslmode=require&x=${bad}`, REVIEW, denied), /production or staging/);
  }
  assert.throws(() => adminTarget(pooler(REVIEW), '', denied), /REVIEW_PROJECT_REF/);
  assert.throws(() => adminTarget(pooler('tsrqponmlkjihgfedcba'), REVIEW, denied), /does not belong/);
  assert.throws(() => adminTarget(`${pooler(REVIEW)}?host=elsewhere`, REVIEW, denied), /no option/);
  assert.throws(() => adminTarget(pooler(REVIEW), 'local', denied), /this machine only/);
  assert.equal(adminTarget('postgres://u@127.0.0.1:1/x', 'local', denied).local, true);
});

test('a refusal never repeats the address', () => {
  try {
    adminTarget('postgres://someone:hunter2@example.invalid/x', REVIEW, denied);
    assert.fail('accepted');
  } catch (error) {
    assert.doesNotMatch(error.message, /hunter2|example\.invalid|someone/);
  }
});

test('the reviewer hash is one the app accepts', async () => {
  assert.equal(await verifyPassword('not a real password', appPasswordHash('not a real password')), true);
  assert.equal(await verifyPassword('something else', appPasswordHash('not a real password')), false);
});

test('a service key of another project is refused', () => {
  const key = (ref, role = 'service_role') => `h.${Buffer.from(JSON.stringify({ ref, role })).toString('base64url')}.s`;
  const listed = (api_key) => JSON.stringify([{ name: 'anon', api_key: 'x' }, { name: 'service_role', api_key }]);
  assert.equal(serviceKeyFor(listed(key(REVIEW)), REVIEW), key(REVIEW));
  assert.throws(() => serviceKeyFor(listed(key(denied[0])), REVIEW), /not the service key/);
  assert.throws(() => serviceKeyFor(listed(key(REVIEW, 'anon')), REVIEW), /not the service key/);
  assert.throws(() => serviceKeyFor('[]', REVIEW), /did not list/);
});

test('another program cannot echo an address or verifier through us', () => {
  const out = scrub(`failed postgres://a:b@c/d ${scramVerifier('p')} hidden-value`, ['hidden-value']);
  assert.doesNotMatch(out, /postgres:|SCRAM|hidden-value/);
});
