import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import projectRoutes from '../src/routes/projects';

const PROJECT = 6101;
const REPORT = 'ZNT1001 1200\nZNT1002 800';

const state: { position: string; email: string } = { position: '', email: '' };

const app = new Hono();
app.use('*', async (c, next) => {
  c.set('user' as never, {
    id: 4242, email: state.email, position_id: 1, position_name: state.position, permissions: [],
    permissions_set: new Set(), page_access: { 'projects.list': 'full', projects: 'full' },
  } as never);
  c.set('companyId' as never, 1 as never);
  c.set('allowedCompanyIds' as never, [1] as never);
  await next();
});
app.route('/api/projects', projectRoutes);

async function actions(path: string, position: string, email = 'someone@example.com') {
  Object.assign(state, { position, email });
  const res = await app.request(`/api/projects/${PROJECT}${path}`, {}, env);
  expect(res.status).toBe(200);
  const body = await res.json() as { activity?: Array<{ action: string; note: string | null }>; data?: Array<{ action: string; note: string | null }> };
  return (body.activity ?? body.data ?? []).map((row) => `${row.action}:${row.note ?? ''}`).sort();
}

beforeAll(async () => {
  try { await env.DB.prepare('ALTER TABLE projects ADD COLUMN company_id INTEGER').run(); } catch { /* already there */ }
});

beforeEach(async () => {
  await env.DB.exec('DELETE FROM project_activity');
  await env.DB.exec('DELETE FROM projects');
  await env.DB.exec('DELETE FROM users WHERE id = 4243');
  await env.DB.prepare(`INSERT INTO users (id, email, name, status, role_id) VALUES (4243, 'pic@example.com', 'Pic', 'active', 1)`).run();
  await env.DB.prepare(`INSERT INTO projects (id, code, name, pic_id, company_id) VALUES (?, 'P-M', 'Money', 4243, 1)`).bind(PROJECT).run();
  for (const [action, note] of [['finance_line_add', '1500'], ['finance_edit', 'Total Sales set'], ['sales_report_add', ''], ['note', 'booth is ready'], ['note', REPORT]]) {
    await env.DB.prepare(`INSERT INTO project_activity (project_id, action, note) VALUES (?, ?, ?)`).bind(PROJECT, action, note).run();
  }
});

describe.each(['', '/activity'])('GET /api/projects/:id%s', (path) => {
  test('a salesperson who is not on the event gets the chat without the money', async () => {
    expect(await actions(path, 'Sales Executive')).toEqual(['note:booth is ready']);
  });

  test('the event\'s own PIC still reads the sales report, not the finance entries', async () => {
    expect(await actions(path, 'Sales Executive', 'pic@example.com')).toEqual([`note:${REPORT}`, 'note:booth is ready'].sort());
  });

  test('a finance viewer gets everything', async () => {
    expect(await actions(path, 'Finance Manager')).toHaveLength(5);
  });
});
