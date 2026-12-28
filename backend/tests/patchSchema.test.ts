import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { patchOf } from '../src/scm/lib/patch-schema';

const create = z.object({
  name: z.string().min(1),
  modelIds: z.array(z.string()).default([]),
  active: z.boolean().default(true),
  note: z.string().nullable().optional(),
});

describe('patchOf', () => {
  test('a field the edit did not send stays out, so the saved value is kept', () => {
    expect(patchOf(create).parse({})).toEqual({});
    expect(patchOf(create).parse({ name: 'A' })).toEqual({ name: 'A' });
  });

  test('a field that was sent is checked by the create form\'s own rule', () => {
    expect(patchOf(create).parse({ modelIds: [], active: false, note: null })).toEqual({ modelIds: [], active: false, note: null });
    expect(patchOf(create).safeParse({ name: '' }).success).toBe(false);
    expect(patchOf(create).safeParse({ active: 'yes' }).success).toBe(false);
  });

  test('no route builds an edit form with .partial() on its create form', () => {
    const dir = join(__dirname, '../src/scm/routes');
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => /=\s*\w+\.partial\(\)/.test(readFileSync(join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
