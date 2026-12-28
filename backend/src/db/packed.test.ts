// @vitest-project workers
import { describe, expect, it, vi } from 'vitest';
import { isPackingOn, readPacked } from './packed';

/** 40 rows sealed by pgcrypto on PostgreSQL, so this proves the opener against Postgres's own bytes in the test runtime. */
const SEALED = 'AAAA4sMEBAcAAtLAGQG1ZdvigPo4kXjJqo2XVI+W3rUl1kme4Q6DW0VodOoighu9Z5g6B5xjBxGCjJ5gD5r5R6DnrAnNyMKEiBRnsyc6YJc5fUKZHZ2VsXRuP0NTP1dFvNC3IkOui8SRkN8/4WVQDN3FKXki8AZTMe3R0Xn38E4kTCIgUu0uhdJ3jYyiHGoSfiX3Xsr458Pg5ucnadAfJ+xWQrh4Imz2iJmTiR4PosHdfim1Su8mTujM+KniFWOZmP0guGrblFAN+5tYMnlRZRGrjHGv1V9ecKNeHim34p/+tRWflKw=';
const ROWS = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: 'Café 沙发' }));

describe('readPacked', () => {
  it('opens what pgcrypto sealed', async () => {
    const run = vi.fn(async () => [{ packed: SEALED }]);
    expect(await readPacked('SELECT 1', true, run as never)).toEqual(ROWS);
    expect(run).toHaveBeenCalledOnce();
  });

  it('serves the plain read when the packed answer cannot be opened', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const run = vi.fn(async (sql: string) => (sql === 'SELECT 1' ? ROWS : [{ packed: SEALED.slice(0, -8) }]));
    expect(await readPacked('SELECT 1', true, run as never)).toEqual(ROWS);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('switched off, sends the SELECT unchanged', async () => {
    const run = vi.fn(async () => ROWS);
    await readPacked('SELECT 1', false, run as never);
    expect(run.mock.calls).toEqual([['SELECT 1']]);
  });

  it('is off unless the variable says on', () => {
    expect([undefined, 'off', 'ON', 'on'].map((DB_PACKED) => isPackingOn({ DB_PACKED }))).toEqual([false, false, false, true]);
  });
});
