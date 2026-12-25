export type ServiceKey = "connect" | "shared";

const CONNECT: readonly [string, RegExp][] = [
  ["GET", /^\/api\/companies$/],
  ["GET", /^\/api\/users$/],
  ["GET", /^\/api\/users\/\d+\/companies$/],
  ["POST", /^\/api\/connect\/payments$/],
];

const SHARED_NEVER: readonly string[] = [
  "/api/mcp", "/api/mcp-admin", "/api/record-reads", "/api/assistant", "/api/agents",
  "/api/users", "/api/field-pin", "/api/totp", "/api/pos", "/api/pos-admin",
  "/api/roles", "/api/positions", "/api/position-capabilities", "/api/position-policy", "/api/settings",
  "/api/hr", "/api/attendance", "/api/mail-center", "/api/audit", "/api/audit-feed", "/api/logs",
  "/api/admin/ai-usage", "/api/admin/ocr",
  "/api/scm/hr", "/api/scm/staff", "/api/scm/entity-audit-log", "/api/scm/threepl-logins", "/api/inbox",
];

const HISTORY_WORDS = new Set([
  "amendment", "amendments", "audit", "change", "changes", "corrections", "history", "revision", "revisions", "activity", "timeline", "overrides", "log", "logs", "logins",
]);
const namesHistory = (path: string): boolean => path.split(/[/._-]/).some((word) => HISTORY_WORDS.has(word));

/**
 * What a key that belongs to a system, not a person, may call.
 * Houzs Connect's key: its staff sync and its payment push, nothing else.
 * The older shared key: the same, plus reading; never a change, an AI switch,
 * accounts and rights, HR, mail, or any path named as a history of who changed what.
 */
export function serviceKeyAllows(key: ServiceKey, method: string, path: string): boolean {
  const verb = method === "HEAD" ? "GET" : method;
  const clean = path.replace(/\/+$/, "");
  if (CONNECT.some(([m, re]) => m === verb && re.test(clean))) return true;
  if (key === "connect" || verb !== "GET") return false;
  const lower = clean.toLowerCase();
  if (/%|\/\/|\/\.\.?(\/|$)/.test(lower)) return false;
  if (namesHistory(lower)) return false;
  return !SHARED_NEVER.some((p) => lower === p || lower.startsWith(`${p}/`));
}
