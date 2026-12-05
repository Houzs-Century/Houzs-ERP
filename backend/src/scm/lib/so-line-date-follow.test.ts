import { describe, expect, it, vi } from 'vitest';

vi.mock('./downstream-lock', () => ({
  readSoLineFreeze: vi.fn(async () => ({ ok: true, freeze: { unlinked: false, frozenLineIds: new Set(['L-on-do']) } })),
}));

import { followHeaderReschedule, headerEffectiveDate, rescheduleFollow } from './so-line-date-follow';

type Line = { id: string; doc_no: string; company_id: number; line_delivery_date: string | null; line_delivery_date_overridden: boolean };

function fakeSb(lines: Line[]) {
  return {
    from: () => {
      const filters: Array<(l: Line) => boolean> = [];
      let patch: Partial<Line> = {};
      const q = {
        update(p: Partial<Line>) { patch = p; return q; },
        eq(col: keyof Line, v: unknown) { filters.push((l) => l[col] === v); return q; },
        not(col: keyof Line, _op: string, list: string) {
          const ids = list.slice(1, -1).split(',').map((s) => s.replace(/"/g, ''));
          filters.push((l) => !ids.includes(String(l[col])));
          return q;
        },
        async select() {
          const hit = lines.filter((l) => filters.every((f) => f(l)));
          for (const l of hit) Object.assign(l, patch);
          return { data: hit.map((l) => ({ id: l.id })), error: null };
        },
      };
      return q;
    },
  };
}

describe('a planning reschedule moves the lines that still carry the old date', () => {
  it('reads the header date as amended, else customer', () => {
    expect(headerEffectiveDate('2026-12-10', '2026-12-03')).toBe('2026-12-10');
    expect(headerEffectiveDate(null, '2026-12-03')).toBe('2026-12-03');
    expect(rescheduleFollow('2026-12-03', '2026-12-03')).toBeNull();
    expect(rescheduleFollow(null, '2026-12-03')).toBeNull();
  });

  it('moves old-date lines, keeps a deliberately different line, a line on a DO and another company', async () => {
    const lines: Line[] = [
      { id: 'L1', doc_no: 'SO-1', company_id: 1, line_delivery_date: '2026-12-03', line_delivery_date_overridden: true },
      { id: 'L2', doc_no: 'SO-1', company_id: 1, line_delivery_date: '2026-12-20', line_delivery_date_overridden: true },
      { id: 'L-on-do', doc_no: 'SO-1', company_id: 1, line_delivery_date: '2026-12-03', line_delivery_date_overridden: true },
      { id: 'L4', doc_no: 'SO-1', company_id: 2, line_delivery_date: '2026-12-03', line_delivery_date_overridden: true },
    ];
    const moved = await followHeaderReschedule(fakeSb(lines), 'SO-1', 1, '2026-12-03', '2026-12-10');
    expect(moved).toBe(1);
    expect(lines.map((l) => l.line_delivery_date)).toEqual(['2026-12-10', '2026-12-20', '2026-12-03', '2026-12-03']);
  });
});
