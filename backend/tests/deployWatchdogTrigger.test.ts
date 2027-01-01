import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { triggerDeployWatchdog } from '../src/lib/github-workflow';
import type { Env } from '../src/types';

afterEach(() => vi.unstubAllGlobals());

describe('triggerDeployWatchdog', () => {
  test('asks GitHub to run deploy-watchdog.yml on main', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await triggerDeployWatchdog({ GITHUB_TOKEN: 'tok' } as Env)).toEqual({ ok: true, status: 204 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/Houzs-Century/Houzs-ERP/actions/workflows/deploy-watchdog.yml/dispatches');
    expect(JSON.parse(init.body as string)).toEqual({ ref: 'main' });
  });

  test('a refusal fails the job, and no token means no call', async () => {
    const fetchMock = vi.fn(async () => new Response('bad credentials', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(triggerDeployWatchdog({ GITHUB_TOKEN: 'bad' } as Env)).rejects.toThrow('HTTP 401');
    expect(await triggerDeployWatchdog({} as Env)).toEqual({ skipped: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('the workflow can be started from outside and keeps its own schedule', () => {
    const yml = readFileSync(new URL('../../.github/workflows/deploy-watchdog.yml', import.meta.url), 'utf8');
    expect(yml).toMatch(/^ {2}workflow_dispatch:/m);
    expect(yml).toMatch(/- cron: "\*\/15 \* \* \* \*"/);
  });
});
