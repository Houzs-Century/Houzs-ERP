import { describe, expect, test } from 'vitest';
import { vpPushOrThrow } from './vp-push-verdict';

const push = (action: string) => ({ companies: [{ companyId: 1, action: 'sent' }, { companyId: 2, action, note: 'http 422' }] });

describe('a Venture Portal push that did not get through is a failed run', () => {
  test.each(['failed', 'build_failed', 'retry', 'refused_unchanged'])('%s throws and names the company', (action) => {
    expect(() => vpPushOrThrow(push(action))).toThrow(`company 2: ${action} (http 422)`);
  });

  test.each(['retail_url_unknown', 'companies_read_failed', 'state_read_failed', 'changes_read_failed'])('%s throws', (skipped) => {
    expect(() => vpPushOrThrow({ skipped, companies: [] })).toThrow(skipped);
  });

  test('sent, unchanged, switched off and not set up are good runs', () => {
    for (const action of ['sent', 'unchanged']) expect(vpPushOrThrow(push(action))).toEqual(push(action));
    for (const skipped of ['feed_off', 'not_configured', 'unchanged']) expect(vpPushOrThrow({ skipped, companies: [] }).skipped).toBe(skipped);
  });
});
