import { describe, expect, it, vi } from 'vitest';
import { forwardToPos2990, pos2990Refusal, posCommissionPath } from './hr-pos2990';
import { POS_2990_API } from '../lib/pos-2990-kpi-rules';

describe('which paths reach 2990', () => {
  it('forwards the commission paths the vendored client calls', () => {
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/config')).toBe('/commission/config');
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/payout/locked')).toBe('/commission/payout/locked');
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/showroom-targets/demo-venue')).toBe('/commission/showroom-targets/demo-venue');
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/item-kpi/1b2c%20x')).toBe('/commission/item-kpi/1b2c%20x');
  });

  it('forwards nothing outside /commission, and no dot segment', () => {
    expect(posCommissionPath('/api/scm/hr/pos-2990/auth/me')).toBeNull();
    expect(posCommissionPath('/api/scm/hr/pos-2990/commissionx')).toBeNull();
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/../auth/me')).toBeNull();
    expect(posCommissionPath('/api/scm/hr/pos-2990/commission/%2e%2e/auth')).toBeNull();
  });
});

describe('who may pass', () => {
  const base = { access: 'read' as const, canRead: true, canManage: false, allowed: [1, 2] };

  it('lets an HR reader read and an HR manager write', () => {
    expect(pos2990Refusal(base)).toBeNull();
    expect(pos2990Refusal({ ...base, access: 'write', canManage: true })).toBeNull();
  });

  it('refuses a write without scm.hr.manage, and a read without either key', () => {
    expect(pos2990Refusal({ ...base, access: 'write' })?.reason).toBe('missing scm.hr.manage');
    expect(pos2990Refusal({ ...base, canRead: false })?.reason).toBe('missing scm.hr.read');
  });

  it('refuses an account not granted 2990, whatever its keys', () => {
    expect(pos2990Refusal({ ...base, canManage: true, allowed: [1] })?.status).toBe(403);
    expect(pos2990Refusal({ ...base, allowed: undefined })).toBeNull();
  });
});

describe('the forward', () => {
  it('sends the method, query, body, bearer and content type, and nothing else', async () => {
    const f = vi.fn(async () => new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json' } }));
    const res = await forwardToPos2990({
      method: 'POST', path: '/commission/payout/close', search: '?x=1',
      authorization: 'Bearer t', contentType: 'application/json', body: '{"from":"2026-11-16"}',
    }, f as typeof fetch);
    expect(f).toHaveBeenCalledWith(`${POS_2990_API}/commission/payout/close?x=1`, expect.objectContaining({
      method: 'POST',
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: '{"from":"2026-11-16"}',
    }));
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true });
  });

  it('passes a refusal through with its reason', async () => {
    const f = vi.fn(async () => new Response('{"error":"out_of_order","reason":"periods are locked in order"}', { status: 409 }));
    const res = await forwardToPos2990({
      method: 'POST', path: '/commission/payout/close', search: '',
      authorization: 'Bearer t', contentType: undefined, body: '{}',
    }, f as typeof fetch);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'out_of_order' });
  });

  it('says so when 2990 does not answer', async () => {
    const f = vi.fn(async () => { throw new TypeError('fetch failed'); });
    const res = await forwardToPos2990({
      method: 'GET', path: '/commission/config', search: '',
      authorization: 'Bearer t', contentType: undefined, body: undefined,
    }, f as typeof fetch);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'pos_unreachable' });
  });
});
