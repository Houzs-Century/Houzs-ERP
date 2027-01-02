import { describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { PAGE, PAGED_ROWS_MAX, readAll, readAllIn } from './paginate-all';

const pad = (n: number) => String(n).padStart(6, '0');
const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: pad(i), doc: `d-${i % 300}` }));

describe('readAll', () => {
  it('returns every row behind a server that answers at most 1,000', async () => {
    const sb = fakeSb({ t: rows(2_345) }, {}, [], [], PAGE);
    const r = await readAll<Row>((from, to) => sb.from('t').select('*').order('id').range(from, to));
    expect(r.error).toBeNull();
    expect(new Set(r.data!.map((x) => x.id)).size).toBe(2_345);
  });

  it('pages one builder that carries its order already', async () => {
    const sb = fakeSb({ t: rows(1_500) }, {}, [], [], PAGE);
    const q = sb.from('t').select('*').order('id');
    expect((await readAll<Row>((from, to) => q.range(from, to))).data).toHaveLength(1_500);
  });

  it('a page that fails takes the whole read with it', async () => {
    const r = await readAll((from) => Promise.resolve(from === 0
      ? { data: Array.from({ length: PAGE }, (_, i) => i), error: null }
      : { data: null, error: { message: 'timeout' } }));
    expect(r).toEqual({ data: null, error: { message: 'timeout' } });
  });

  it('a table past the page limit is an error, never a shorter list', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const r = await readAll((from, to) => Promise.resolve({ data: Array.from({ length: to - from + 1 }, () => 1), error: null }));
    warn.mockRestore();
    expect(r.data).toBeNull();
    expect(r.error).toMatchObject({ code: 'READ_INCOMPLETE' });
    expect(r.error!.message).toContain(String(PAGED_ROWS_MAX));
  });
});

describe('readAllIn', () => {
  it('returns every line of a long list of parents, each once, when a parent is named twice', async () => {
    const sb = fakeSb({ t: rows(4_200) }, {}, [], [], PAGE);
    const docs = Array.from({ length: 300 }, (_, i) => `d-${i}`);
    const r = await readAllIn<Row>([...docs, ...docs], (batch, from, to) => sb.from('t').select('*').in('doc', batch).order('id').range(from, to));
    expect(r.error).toBeNull();
    expect(r.data).toHaveLength(4_200);
  });

  it('one batch that fails fails the read', async () => {
    const r = await readAllIn(Array.from({ length: 250 }, (_, i) => `d-${i}`), (batch) => Promise.resolve(batch.includes('d-249')
      ? { data: null, error: { message: 'timeout' } }
      : { data: [1], error: null }));
    expect(r).toEqual({ data: null, error: { message: 'timeout' } });
  });
});
