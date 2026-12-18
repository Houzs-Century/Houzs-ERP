import { describe, expect, test } from 'vitest';
import { approveEach } from './product-request-queries';

describe('approveEach', () => {
  test('approves every request in order, adds up the lines that still need a Model, and keeps going past a refusal', async () => {
    const seen: string[] = [];
    const out = await approveEach(
      [{ id: 'a', request_no: 'PDR-1' }, { id: 'b', request_no: 'PDR-2' }, { id: 'c', request_no: 'PDR-3' }],
      async (id) => {
        seen.push(id);
        if (id === 'b') throw new Error('PDR-2 is approved — only a waiting request is approved.');
        return { pendingModels: id === 'c' ? 2 : 0 };
      },
    );
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(out.approved).toEqual(['PDR-1', 'PDR-3']);
    expect(out.failed).toEqual([{ requestNo: 'PDR-2', message: 'PDR-2 is approved — only a waiting request is approved.' }]);
    expect(out.pendingModels).toBe(2);
  });
});
