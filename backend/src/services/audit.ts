import type { Context } from "hono";
import type { Env } from "../types";
import { clientIp } from "../middleware/rateLimit";
import { auditSessionOf, type AuditSessionSource } from "./audit-session";


export interface AuditInput {
  action: string;
  entityType?: string | null;
  entityId?: string | number | null;
  summary?: string | null;
  meta?: unknown;
  actorId?: number | null;
  actorEmail?: string | null;
  ip?: string | null;
  requestId?: string | null;
  impersonatorId?: number | null;
  impersonatorEmail?: string | null;
  actingStaffName?: string | null;
}

/** Low-level insert. Never throws. Prefer `audit(c, ...)` from a route. */
export async function writeAudit(env: Env, e: AuditInput): Promise<void> {
  try {
    const cols = ["actor_id", "actor_email", "action", "entity_type", "entity_id", "summary", "meta", "ip", "request_id"];
    const vals: unknown[] = [
      e.actorId ?? null,
      e.actorEmail ?? null,
      e.action,
      e.entityType ?? null,
      e.entityId == null ? null : String(e.entityId),
      e.summary ?? null,
      e.meta == null ? null : JSON.stringify(e.meta),
      e.ip ?? null,
      e.requestId ?? null,
    ];
    const add = (col: string, v: unknown): void => {
      cols.push(col);
      vals.push(v);
    };
    if (e.impersonatorId != null) add("impersonator_id", e.impersonatorId);
    if (e.impersonatorEmail) add("impersonator_email", e.impersonatorEmail);
    if (e.actingStaffName) add("acting_staff_name", e.actingStaffName);
    await env.DB.prepare(
      `INSERT INTO audit_events (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    )
      .bind(...vals)
      .run();
  } catch (err) {
    console.error("[audit] insert failed — row lost, replay from this line", {
      action: e.action,
      entityType: e.entityType ?? null,
      entityId: e.entityId == null ? null : String(e.entityId),
      summary: e.summary ?? null,
      actorId: e.actorId ?? null,
      actorEmail: e.actorEmail ?? null,
      requestId: e.requestId ?? null,
      hasMeta: e.meta != null,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Route-level helper: fills actor / ip / request-id from the context. */
export async function audit(
  c: Context<{ Bindings: Env }>,
  e: AuditInput,
): Promise<void> {
  const user = c.get("user");
  const session = auditSessionOf(user as AuditSessionSource | undefined);
  const meta = session?.via ? { ...(e.meta && typeof e.meta === "object" && !Array.isArray(e.meta) ? (e.meta as Record<string, unknown>) : e.meta == null ? {} : { value: e.meta }), via: session.via } : e.meta;
  await writeAudit(c.env, {
    ...e,
    meta,
    actorId: e.actorId ?? user?.id ?? null,
    actorEmail: e.actorEmail ?? user?.email ?? null,
    impersonatorId: e.impersonatorId ?? session?.impersonatorId ?? null,
    impersonatorEmail: e.impersonatorEmail ?? session?.impersonatorEmail ?? null,
    actingStaffName: e.actingStaffName ?? session?.actingStaffName ?? null,
    ip: e.ip ?? clientIp(c),
    requestId: e.requestId ?? c.get("requestId") ?? null,
  });
}
