import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { unknownStatusInWords } from './unknown-status';

const app = new Hono();
app.use('/*', unknownStatusInWords());
app.get('/list', (c) => c.json({ error: 'load_failed', reason: `invalid input value for enum scm.mfg_so_status: "${c.req.query('status')}"` }, 500));
app.get('/broken', (c) => c.json({ error: 'load_failed', reason: 'connection lost' }, 500));
app.get('/fine', (c) => c.json({ rows: [1] }));

describe('unknownStatusInWords', () => {
  it('a status the list does not have is a sentence, not a failed read', async () => {
    const res = await app.request('/list?status=OUTSTANDING');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'unknown_status',
      message: '"OUTSTANDING" is not a status on this list. Ask for the list without a status to see the ones in use.',
    });
  });

  it('a real failure stays a failure', async () => {
    const res = await app.request('/broken?status=DELIVERED');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed', reason: 'connection lost' });
  });

  it('a good answer is left alone', async () => {
    expect(await (await app.request('/fine?status=DELIVERED')).json()).toEqual({ rows: [1] });
  });

  it('a refused value nobody asked for as a status stays a failure', async () => {
    expect((await app.request('/list')).status).toBe(500);
  });
});
