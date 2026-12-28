/**
 * Who REALLY acted, for the audit trail (owner 2026-12-13): a "log in as"
 * session names the owner behind it, a shared account names the person at the
 * keyboard. Read off the signed-in user, carried to every audit writer.
 */
export type AuditSession = {
  impersonatorId: number | null;
  impersonatorEmail: string | null;
  impersonatorName: string | null;
  actingStaffName: string | null;
  via: string | null;
};

/** The channel a write through the AI Connector is recorded under (owner 2026-12-13). */
export const AI_CONNECTOR_VIA = "ai-connector";

/** The session origin of every request made with an AI connector token, the Approve click included. */
export const MCP_SESSION_ORIGIN = "mcp";

/** The two session facts a signed-in user carries (services/auth.ts AuthUser). */
export type AuditSessionSource = {
  impersonator?: { id: number; email: string | null; name: string | null } | null;
  acting_staff_name?: string | null;
  audit_via?: string | null;
};

const clean = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? s.slice(0, 120) : null;
};

/** The session's audit facts, or null for an ordinary login (nothing to add to a row). */
export function auditSessionOf(user: AuditSessionSource | null | undefined): AuditSession | null {
  if (!user) return null;
  const imp = user.impersonator ?? null;
  const acting = clean(user.acting_staff_name);
  const via = clean(user.audit_via);
  if (!imp && !acting && !via) return null;
  return {
    impersonatorId: imp ? imp.id : null,
    impersonatorEmail: imp ? clean(imp.email) : null,
    impersonatorName: imp ? clean(imp.name) ?? clean(imp.email) : null,
    actingStaffName: acting,
    via,
  };
}

/**
 * The name a history row shows. The real operator goes into the name itself so
 * every reader (the History drawer, the Change Log, the AI connector) shows him
 * without a reader change; the structured columns carry the same facts.
 */
export function auditActorLabel(name: string | null, s: AuditSession | null): string | null {
  if (!s) return name;
  const parts: string[] = [];
  if (s.impersonatorName) parts.push(`login-as by ${s.impersonatorName}`);
  if (s.actingStaffName) parts.push(`acting: ${s.actingStaffName}`);
  if (!parts.length) return name;
  return `${name ?? "unknown"} [${parts.join("; ")}]`;
}

/** Columns for scm.entity_audit_log / scm.mfg_so_audit_log. Empty for an ordinary login, so the insert stays as it was. */
export function scmAuditSessionColumns(s: AuditSession | null): { impersonator_name?: string; acting_staff_name?: string; source?: string } {
  if (!s) return {};
  return {
    ...(s.impersonatorName ? { impersonator_name: s.impersonatorName } : {}),
    ...(s.actingStaffName ? { acting_staff_name: s.actingStaffName } : {}),
    ...(s.via ? { source: s.via } : {}),
  };
}

const bySupabase = new WeakMap<object, AuditSession>();

/** Tie a request's audit facts to its SCM client (scm/middleware/auth.ts), so every SCM writer finds them. */
export function bindAuditSession(sb: unknown, s: AuditSession | null): void {
  if (s && sb && typeof sb === "object") bySupabase.set(sb, s);
}

/** The audit facts bound to this SCM client, or null. */
export function auditSessionFor(sb: unknown): AuditSession | null {
  return sb && typeof sb === "object" ? bySupabase.get(sb) ?? null : null;
}

const userBySupabase = new WeakMap<object, number>();

/** Tie the login behind this request to its SCM client: the person who logged in, never the one they "log in as". */
export function bindAuditUser(sb: unknown, user: (AuditSessionSource & { id?: unknown }) | null | undefined): void {
  const id = Number(user?.impersonator?.id ?? user?.id);
  if (sb && typeof sb === "object" && Number.isInteger(id) && id > 0) userBySupabase.set(sb, id);
}

/** The login id a history row is written under, or null when no person is behind the client. */
export function auditUserFor(sb: unknown): number | null {
  return sb && typeof sb === "object" ? userBySupabase.get(sb) ?? null : null;
}

/** A transaction client inherits the request client's facts (scm/lib/pg-supabase-transaction.ts). */
export function inheritAuditSession(from: unknown, to: unknown): void {
  bindAuditSession(to, auditSessionFor(from));
  bindAuditUser(to, { id: auditUserFor(from) });
}
