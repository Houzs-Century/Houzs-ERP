/* One correction, one transaction (scripts/lib/whole-or-nothing.mjs; owner 2026-12-21, 「一起修」). Pinned: what is kept and
   what is taken back, that a statement the app only logged still takes it back, that document numbers are claimed outside,
   and that a function the database does not have is never called. The fake answers as postgres.js does: a failed statement
   makes the whole transaction roll back, whatever the work itself answers. */
import { describe, expect, test } from 'vitest';
import { wholeOrNothing } from '../scripts/lib/whole-or-nothing.mjs';

function database({ functions = ['next_doc_no_n'], fails = null } = {}) {
  const ran = [];
  const run = (where) => async (text, params) => {
    if (/pg_proc/.test(text)) return functions.includes(params[0]) ? [{}] : [];
    ran.push(`${where} ${text.replace(/"/g, '').split('(')[0].trim()}`);
    if (fails && text.includes(fails)) throw new Error(`${fails} does not go in`);
    return [{ result: 7 }];
  };
  return {
    ran,
    unsafe: run('outside'),
    begin: async (work) => {
      let first = null;
      ran.push('BEGIN');
      try {
        const out = await work({ unsafe: (text, params) => { const q = run('inside')(text, params); q.catch((e) => { first ??= e; }); return q; } });
        if (first) throw first;
        ran.push('COMMIT');
        return out;
      } catch (e) {
        ran.push('ROLLBACK');
        throw e;
      }
    },
  };
}
const insert = (sb, table) => sb.from(table).insert({ id: 1 });

describe('one item, whole or not at all', () => {
  test('done keeps everything it wrote, in one transaction', async () => {
    const db = database();
    const out = await wholeOrNothing(db)(async (sb) => { await insert(sb, 'papers'); await insert(sb, 'entries'); return { done: 'SI-1' }; });
    expect(out).toEqual({ done: 'SI-1' });
    expect(db.ran).toEqual(['BEGIN', 'inside INSERT INTO scm.papers', 'inside INSERT INTO scm.entries', 'COMMIT']);
  });

  test('left and refused are given back as they are, with nothing written', async () => {
    for (const answer of [{ left: 'already_invoiced' }, { refused: 'its revenue does not post: group_unbound' }]) {
      const db = database();
      expect(await wholeOrNothing(db)(async (sb) => { await insert(sb, 'papers'); return answer; })).toEqual(answer);
      expect(db.ran.at(-1)).toBe('ROLLBACK');
    }
  });

  test('a throw takes everything back', async () => {
    const db = database();
    await expect(wholeOrNothing(db)(async (sb) => { await insert(sb, 'papers'); throw new Error('it reads back wrong'); })).rejects.toThrow('it reads back wrong');
    expect(db.ran.at(-1)).toBe('ROLLBACK');
  });

  test('a failed statement takes everything back and is named, also when the work went on, refused, or blamed something else', async () => {
    for (const end of [() => ({ done: 'SI-1' }), () => ({ refused: 'items_insert_failed' }), () => { throw new Error('its notes are missing'); }]) {
      const db = database({ fails: 'entries' });
      const work = async (sb) => { await insert(sb, 'papers'); expect((await insert(sb, 'entries')).error.message).toContain('entries does not go in'); return end(); };
      await expect(wholeOrNothing(db)(work)).rejects.toThrow('entries does not go in');
      expect(db.ran.at(-1)).toBe('ROLLBACK');
    }
  });

  test('a document number is claimed outside, so its counter is not held while the item runs', async () => {
    const db = database();
    await wholeOrNothing(db)(async (sb) => {
      expect(await sb.rpc('next_doc_no_n', { p_series: 'HC-SI-2612', p_floor: 3 })).toEqual({ data: 7, error: null });
      return { done: true };
    });
    expect(db.ran).toEqual(['BEGIN', 'outside SELECT scm.next_doc_no_n', 'COMMIT']);
  });

  test('a function the database does not have is answered as missing and never called; one it has runs inside', async () => {
    const db = database({ functions: ['next_doc_no_n', 'on_file'] });
    await wholeOrNothing(db)(async (sb) => {
      expect(await sb.rpc('apply_customer_credit_to_si', {})).toEqual({ data: null, error: { code: '42883', message: 'function scm.apply_customer_credit_to_si does not exist' } });
      expect(await sb.rpc('on_file', { p: 1 })).toEqual({ data: 7, error: null });
      return { done: true };
    });
    expect(db.ran).toEqual(['BEGIN', 'inside SELECT scm.on_file', 'COMMIT']);
  });

  test('a method the shim does not implement is not kept', async () => {
    const db = database();
    const work = async (sb) => { try { sb.from('papers').select('id').textSearch('a', 'b'); } catch { /* the app would log it and go on */ } return { done: true }; };
    await expect(wholeOrNothing(db)(work)).rejects.toThrow('a method it does not implement');
    expect(db.ran).toEqual(['BEGIN', 'ROLLBACK']);
  });
});
