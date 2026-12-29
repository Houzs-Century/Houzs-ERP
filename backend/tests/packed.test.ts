import 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { isPackingOn, readPacked, unseal } from '../src/db/packed';

const SEALED_BY_PGCRYPTO = 'AAAA4sMEBAcAAtLAGQG1ZdvigPo4kXjJqo2XVI+W3rUl1kme4Q6DW0VodOoighu9Z5g6B5xjBxGCjJ5gD5r5R6DnrAnNyMKEiBRnsyc6YJc5fUKZHZ2VsXRuP0NTP1dFvNC3IkOui8SRkN8/4WVQDN3FKXki8AZTMe3R0Xn38E4kTCIgUu0uhdJ3jYyiHGoSfiX3Xsr458Pg5ucnadAfJ+xWQrh4Imz2iJmTiR4PosHdfim1Su8mTujM+KniFWOZmP0guGrblFAN+5tYMnlRZRGrjHGv1V9ecKNeHim34p/+tRWflKw=';
const ROWS = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: 'Café 沙发' }));

function database(sealed: string) {
  const asked: string[] = [];
  const run = <R>(sql: string): Promise<R[]> => {
    asked.push(sql);
    return Promise.resolve((sql === 'SELECT 1' ? ROWS : sql.includes('pgp_sym_encrypt') ? [{ packed: sealed }] : [{ json: JSON.stringify(ROWS) }]) as unknown as R[]);
  };
  return { asked, run };
}

describe('readPacked', () => {
  it('opens what pgcrypto sealed, in one statement', async () => {
    const db = database(SEALED_BY_PGCRYPTO);
    expect(await readPacked('SELECT 1', true, db.run)).toEqual(ROWS);
    expect(db.asked).toHaveLength(1);
    expect(db.asked).not.toContain('SELECT 1');
  });

  it('serves the plain read when the packed answer cannot be opened', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = database(SEALED_BY_PGCRYPTO.slice(0, -8));
    expect(await readPacked('SELECT 1', true, db.run)).toEqual(ROWS);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('switched off, sends the SELECT unchanged', async () => {
    const db = database(SEALED_BY_PGCRYPTO);
    expect(await readPacked('SELECT 1', false, db.run)).toEqual(ROWS);
    expect(db.asked).toEqual(['SELECT 1']);
  });

  it('opens several frames, and a plain tail after a zero length', () => {
    const frame = Uint8Array.from(atob(SEALED_BY_PGCRYPTO), (ch) => ch.charCodeAt(0));
    const tail = new Uint8Array([0, 0, 0, 0, ...new TextEncoder().encode('沙发')]);
    const text = JSON.stringify(ROWS);
    expect(JSON.parse(unseal(frame))).toEqual(ROWS);
    expect(unseal(new Uint8Array([...frame, ...frame, ...tail])).replace(/\s/g, '')).toBe(`${text}${text}沙发`.replace(/\s/g, ''));
  });

  it('is off unless the variable says on', () => {
    expect([undefined, 'off', 'ON', 'on'].map((DB_PACKED) => isPackingOn({ DB_PACKED }))).toEqual([false, false, false, true]);
  });
});
