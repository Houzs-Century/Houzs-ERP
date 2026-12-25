import { describe, expect, it, vi } from 'vitest';
import { outsideBearer } from './outside-bearer';
import { loadPos2990KpiRules } from './pos-2990-kpi-rules';
import { classifyPath } from '../../services/mcp-access';

describe('a connector token never leaves the ERP (audit 2026-12-17)', () => {
  it('outsideBearer drops an AI Connector token and keeps a person session bearer', () => {
    expect(outsideBearer('Bearer hzmcp_zztest')).toBeNull();
    expect(outsideBearer('bearer   hzmcp_zztest')).toBeNull();
    expect(outsideBearer(undefined)).toBeNull();
    expect(outsideBearer('Bearer zztest-session')).toBe('Bearer zztest-session');
  });

  it('the 2990 KPI tile does not call 2990 with a connector token', async () => {
    const fetcher = vi.fn();
    await expect(loadPos2990KpiRules('Bearer hzmcp_zztest', fetcher as unknown as typeof fetch, 0)).rejects.toThrow(/no_bearer/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('erp_get cannot reach the 2990 commission proxy', () => {
    for (const p of ['/api/scm/hr/pos-2990/commission/config', '/api/scm/hr/pos-2990/commission/item-kpi/tile', '/api/scm/hr/pos-2990']) {
      expect(classifyPath(p).ok, p).toBe(false);
    }
  });
});
