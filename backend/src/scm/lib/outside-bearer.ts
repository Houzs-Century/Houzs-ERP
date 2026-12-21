import { MCP_TOKEN_PREFIX } from '../../services/mcp-store';

/**
 * The caller's Authorization header as it may be sent to a host outside the ERP, or null. An AI Connector token
 * never leaves the ERP Worker (audit 2026-12-17: the 2990 commission proxy and the 2990 KPI tile forwarded it to
 * api.2990shome.com), and the outside host could not use it anyway: the ERP refuses it without the inner header.
 */
export function outsideBearer(authorization: string | undefined | null): string | null {
  const v = String(authorization ?? '').trim();
  if (!v) return null;
  const token = /^Bearer\s+(.+)$/i.exec(v)?.[1]?.trim() ?? '';
  if (token.startsWith(MCP_TOKEN_PREFIX)) return null;
  return v;
}
