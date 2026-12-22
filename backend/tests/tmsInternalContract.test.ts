import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { tmsInternal } from '../src/scm/routes/tms-internal';

type Spec = { servers: Array<{ url: string }>; paths: Record<string, Record<string, unknown>> };
const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8')) as Spec;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

const specRoutes = new Set(
  Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.keys(ops).filter((m) => METHODS.includes(m)).map((m) => `${m.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ':$1')}`),
  ),
);

describe('contracts/tms-internal.openapi.json', () => {
  test('is served at the path the ERP mounts', () => {
    expect(spec.servers.map((s) => s.url)).toEqual(['/internal/tms']);
  });

  test('lists the eight endpoints of the contract', () => {
    expect(specRoutes.size).toBe(8);
  });

  test('every route the ERP serves under /internal/tms is in the contract', () => {
    const served = tmsInternal.routes.filter((r) => r.method !== 'ALL').map((r) => `${r.method} ${r.path}`);
    for (const route of served) expect(specRoutes, `${route} is not in the contract`).toContain(route);
  });
});
