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

  const workflow = (file: string) => readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');

  test('the workflow can be started from outside and keeps its own schedule', () => {
    const yml = workflow('deploy-watchdog.yml');
    expect(yml).toMatch(/^ {2}workflow_dispatch:/m);
    expect(yml).toMatch(/- cron: "\*\/15 \* \* \* \*"/);
  });

  test('the release it asks for publishes the server, though main has not changed since the last one', () => {
    expect(workflow('deploy-watchdog.yml')).toContain('gh workflow run deploy.yml --ref main -f republish_server=true');
    const deploy = workflow('deploy.yml');
    expect(deploy).toMatch(/^ {6}republish_server:\n.*\n {8}type: boolean\n {8}default: false$/m);
    expect(deploy).toContain("backend: ${{ inputs.republish_server && 'true' || steps.filter.outputs.backend }}");
  });

  test('a release under way is looked for with one question, so a run between two jobs is not missed', () => {
    const asks = workflow('deploy-watchdog.yml').match(/gh run list .*/g) ?? [];
    expect(asks.filter((l) => !l.includes('--status completed'))).toEqual([
      expect.stringContaining('map(select(.status != "completed")) | length'),
    ]);
  });
});
