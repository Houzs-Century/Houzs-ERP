import { describe, expect, it, vi } from 'vitest';
import { maybeSendPodDeliveredWhatsApp } from './pod-delivered-message';

type Ctx = Parameters<typeof maybeSendPodDeliveredWhatsApp>[0];

describe('maybeSendPodDeliveredWhatsApp through the AI Connector (review 2026-12-15)', () => {
  it('sends nothing and reads nothing when the session is the AI Connector', async () => {
    const supabase = vi.fn();
    const vars: Record<string, unknown> = { sessionOrigin: 'mcp' };
    const c = { env: { CONNECT_WEBHOOK_URL: 'https://connect.example.test/hook', CONNECT_WEBHOOK_KEY: 'test-key' }, get: (k: string) => (k === 'supabase' ? supabase() : vars[k]) } as unknown as Ctx;
    await maybeSendPodDeliveredWhatsApp(c, 'do-1');
    expect(supabase).not.toHaveBeenCalled();
    vars.sessionOrigin = undefined;
    await maybeSendPodDeliveredWhatsApp(c, 'do-1');
    expect(supabase).toHaveBeenCalledTimes(1);
  });
});
