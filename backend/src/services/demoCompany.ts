/**
 * The app-store demo company (named by the STORE_REVIEW_COMPANY_CODE Worker
 * setting). Its documents are invented, and nothing about them may leave the
 * ERP. The shared senders ask here.
 */
export interface DemoCompanyEnv {
  STORE_REVIEW_COMPANY_CODE?: string;
  DB?: D1Database;
}

/** `unknown` = the setting is on and the company list could not be read. A
 *  sender holds that one back too, and says so. */
export type DemoCheck = "demo" | "real" | "unknown";

export function demoCompanyCode(env: DemoCompanyEnv): string | null {
  return String(env.STORE_REVIEW_COMPANY_CODE ?? "").trim().toUpperCase() || null;
}

const CACHE_MS = 60_000;
let cached: { at: number; code: string; id: number } | null = null;

export function resetDemoCompanyCache(): void {
  cached = null;
}

/** The demo company's id; null when no setting or no such company. */
export async function demoCompanyId(env: DemoCompanyEnv): Promise<number | null | "unknown"> {
  const code = demoCompanyCode(env);
  if (!code) return null;
  if (cached && cached.code === code && Date.now() - cached.at < CACHE_MS) return cached.id;
  try {
    if (!env.DB) return "unknown";
    const row = await env.DB.prepare("SELECT id FROM companies WHERE upper(code) = ?")
      .bind(code)
      .first<{ id: number | string }>();
    if (!row) return null;
    cached = { at: Date.now(), code, id: Number(row.id) };
    return cached.id;
  } catch (e) {
    console.error("[demo-company] lookup failed:", (e as Error).message);
    return "unknown";
  }
}

/** `company` is an id or a code, as the sender has it. */
export async function demoCompanyCheck(env: DemoCompanyEnv, company: number | string | null): Promise<DemoCheck> {
  const code = demoCompanyCode(env);
  const raw = String(company ?? "").trim();
  if (!code || !raw) return "real";
  if (raw.toUpperCase() === code) return "demo";
  const asId = Number(raw);
  if (!Number.isFinite(asId)) return "real";
  const id = await demoCompanyId(env);
  if (id === "unknown") return "unknown";
  return id === asId ? "demo" : "real";
}
