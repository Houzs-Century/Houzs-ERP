import { Hono, type Context } from "hono";
import type { Env } from "../types";
import { provisionalCase, readBody, visitDatesOf, type DoorName, type KeptCall } from "../lib/kept-calls";
import { upgradeCode } from "../lib/system-upgrade";
import { failedAnswer, failedAnswers, openFile, settleFailed, type FailedItem } from "../lib/system-upgrade-held";
import { requirePermission } from "../middleware/auth";
import { allowedCompanyIds, houzsCompanyId } from "../scm/lib/companyScope";
import { audit } from "../services/audit";
import { LINK_TABLES } from "../services/heldCalls";

const app = new Hono<{ Bindings: Env }>();
app.use("*", requirePermission("service_cases.write"));

const GONE = { error: "This is no longer on the list. Refresh the page." } as const;
const WHAT: Record<Exclude<DoorName, "sheet">, string> = {
  "form-case": "New service case from the Google Form",
  "form-file": "Photo or file from the Google Form",
  "form-file-by-order": "Photo or file from the Google Form",
  "case-dates": "Visit date from the Delivery sheet",
  survey: "Customer's rating",
  "customer-page": "Customer's message or photo",
  "supplier-page": "Supplier's answer",
};
const NAMES: Partial<Record<string, string>> = {
  text: "Message", rating: "Rating", notes: "Comment", labour: "Labour (RM)", materials: "Materials (RM)", note: "Note",
};

type Case = { id: number; assr_no: string; company_id: number | null; supplier_quote_at: string | null; supplier_service_note: string | null };
const COLUMNS = "a.id, a.assr_no, a.company_id, a.supplier_quote_at, a.supplier_service_note";

const queryOf = (call: KeptCall): URLSearchParams => new URL(call.path, "https://kept").searchParams;

async function caseOf(env: Env, call: KeptCall): Promise<Case | null> {
  if (call.door === "survey" || call.door === "customer-page" || call.door === "supplier-page") {
    return await env.DB.prepare(`SELECT ${COLUMNS} FROM ${LINK_TABLES[call.door]} t JOIN assr_cases a ON a.id = t.assr_id WHERE t.token = ? LIMIT 1`).bind(call.link).first<Case>();
  }
  const id = Number(queryOf(call).get("case_id"));
  if (call.door !== "form-file" || provisionalCase(call.path) !== null || !Number.isSafeInteger(id)) return null;
  return await env.DB.prepare(`SELECT ${COLUMNS} FROM assr_cases a WHERE a.id = ? LIMIT 1`).bind(id).first<Case>();
}

function mayHandle(c: Context, found: Case | null): boolean {
  const allowed = allowedCompanyIds(c);
  const company = found?.company_id ?? houzsCompanyId(c);
  return allowed === undefined || (company !== undefined && allowed.includes(Number(company)));
}

function detailsOf(call: KeptCall): { label: string; value: string }[] {
  if (call.door === "case-dates") return visitDatesOf(call).map(({ assrNo, job, date }) => ({ label: `${assrNo} ${job.toLowerCase()}`, value: date ?? "No date" }));
  const body = readBody(call.body) ?? {};
  const said = typeof body.values === "object" && body.values !== null ? body.values as Record<string, unknown> : body;
  const words = Object.entries(said).flatMap(([key, raw]) => {
    const value = (Array.isArray(raw) ? raw.join(", ") : typeof raw === "string" || typeof raw === "number" ? String(raw) : "").trim().slice(0, 500);
    const label = said === body ? NAMES[key] : key;
    return value && label ? [{ label, value }] : [];
  });
  const order = call.door === "form-file-by-order" ? queryOf(call).get("so") : null;
  return order ? [{ label: "Order", value: order }, ...words] : words;
}

function replacesNewer(call: KeptCall, found: Case | null): boolean {
  return (call.path.endsWith("/supplier-portal/quote") && !!found?.supplier_quote_at) || (call.path.endsWith("/supplier-portal/service-note") && !!found?.supplier_service_note);
}

async function one(c: Context<{ Bindings: Env }>): Promise<{ code: string; item: FailedItem; call: KeptCall; found: Case | null } | null> {
  const code = upgradeCode(c.env);
  const item = code ? await failedAnswer(c.env, code, c.req.param("id") ?? "") : null;
  if (!code || !item?.call || item.call.door === "sheet") return null;
  const found = await caseOf(c.env, item.call);
  return mayHandle(c, found) ? { code, item, call: item.call, found } : null;
}

app.get("/", async (c) => {
  const code = upgradeCode(c.env);
  const rows = [];
  for (const item of code ? await failedAnswers(c.env, code) : []) {
    const { call } = item;
    if (!call || call.door === "sheet") continue;
    const found = await caseOf(c.env, call);
    if (!mayHandle(c, found)) continue;
    const newer = replacesNewer(call, found);
    rows.push({
      id: item.id, at: item.at, why: newer ? "The case already has one. Compare the two yourself." : item.why, event: null, orders: found ? [found.assr_no] : call.door === "case-dates" ? [...new Set(visitDatesOf(call).map((row) => row.assrNo))] : [],
      what: WHAT[call.door], details: detailsOf(call), file: call.file !== null, newer: false, retry: !newer,
    });
  }
  return c.json({ rows });
});

app.get("/:id/file", async (c) => {
  const it = await one(c);
  if (!it?.call.file) return c.json(GONE, 404);
  const type = /^(image\/(jpeg|png|webp|heic|heif|gif)|application\/pdf|video\/[a-z0-9.+-]+)$/.test(it.call.type) ? it.call.type : "application/octet-stream";
  return new Response(openFile(c.env, it.code, it.item.id, it.call.file.parts), {
    headers: { "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
});

app.post("/:id/:how{again|settled}", async (c) => {
  const it = await one(c);
  if (!it) return c.json(GONE, 404);
  const again = c.req.param("how") === "again";
  if (again && replacesNewer(it.call, it.found)) return c.json({ error: "The case already has a newer one, so this older one cannot be put in." }, 409);
  if (!(await settleFailed(c.env, it.code, it.item.id, again))) return c.json(GONE, 404);
  await audit(c, { action: again ? "held_call.put_back" : "held_call.settled", entityType: "held_call", entityId: it.item.id, meta: { door: it.call.door, assrNo: it.found?.assr_no ?? null } });
  return c.json({ ok: true });
});

export default app;
