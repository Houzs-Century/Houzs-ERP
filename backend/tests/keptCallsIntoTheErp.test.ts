import { env } from "cloudflare:test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { app } from "../src/index";
import { issueSurveyToken } from "../src/services/assr";
import { issueStaffToken } from "../src/services/caseTracking";
import { issueSupplierToken } from "../src/services/supplierPortal";

const ARRIVED = "2026-03-01T15:59:07.000Z";
const FORM_KEY = "made-up-form-key";
const own = { ...env, FORM_INTAKE_KEY: FORM_KEY, KEPT_ARRIVED_AT: ARRIVED };
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
const putIn = (method: string, path: string, body: BodyInit | null, headers: Record<string, string>) =>
  app.fetch(new Request(`https://erp.internal${path}`, { method, body, headers }), own as never, ctx);

let caseId = 0;
beforeEach(async () => {
  const row = await env.DB.prepare(
    `INSERT INTO assr_cases (assr_no, doc_no, customer_name, phone, stage) VALUES (?, 'SO-MADE-UP', 'Made-up Customer', '60100000000', 'pending_review') RETURNING id`,
  ).bind(`MADE-${crypto.randomUUID()}`).first<{ id: number }>();
  caseId = row!.id;
});
const history = async () => (await env.DB.prepare(`SELECT action, note, created_at FROM assr_activity WHERE assr_id = ? ORDER BY id`).bind(caseId).all<{ action: string; note: string | null; created_at: string }>()).results;

describe("a call kept during maintenance, put into the real ERP", () => {
  test("a comment carries the time the customer sent it, also when the link has expired since", async () => {
    const link = await issueStaffToken(env as never, caseId);
    await env.DB.prepare(`UPDATE case_track_tokens SET expires_at = '2026-03-01T16:10:00.000Z' WHERE token = ?`).bind(link).run();
    const call = () => putIn("POST", "/api/portal/case/comments", JSON.stringify({ text: "Made-up words" }), { Authorization: `Bearer ${link}`, "Content-Type": "application/json" });
    expect((await call()).status).toBe(200);
    expect(await history()).toEqual([{ action: "customer_comment", note: "Made-up words", created_at: "2026-03-01T15:59:07Z" }]);
    await env.DB.prepare(`UPDATE case_track_tokens SET expires_at = '2026-03-01T15:00:00.000Z' WHERE token = ?`).bind(link).run();
    expect((await call()).status).toBe(401);
  });

  test("a rating is saved with its time, and a second one does not replace it", async () => {
    const link = await issueSurveyToken(env as never, caseId);
    const rate = (rating: number) => putIn("POST", `/api/survey/${link}`, JSON.stringify({ rating }), { "Content-Type": "application/json" });
    expect([(await rate(5)).status, (await rate(1)).status]).toEqual([200, 409]);
    const saved = await env.DB.prepare(`SELECT a.satisfaction_rating AS rating, t.submitted_at FROM assr_survey_tokens t JOIN assr_cases a ON a.id = t.assr_id WHERE t.token = ?`).bind(link).first();
    expect(saved).toEqual({ rating: 5, submitted_at: "2026-03-01 15:59:07" });
  });

  test("a supplier's price, and a customer's photo sent as a stream", async () => {
    const supplier = { Authorization: `Bearer ${await issueSupplierToken(env as never, caseId, null)}`, "Content-Type": "application/json" };
    expect((await putIn("POST", "/api/supplier-portal/quote", JSON.stringify({ labour: 1, materials: 2 }), supplier)).status).toBe(200);
    const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close(); } });
    const customer = { Authorization: `Bearer ${await issueStaffToken(env as never, caseId)}`, "Content-Type": "image/jpeg" };
    expect((await putIn("PUT", "/api/portal/case/attachments?ext=jpg", body, customer)).status).toBe(201);
    const file = await env.DB.prepare(`SELECT r2_key FROM assr_attachments WHERE assr_id = ?`).bind(caseId).first<{ r2_key: string }>();
    expect(new Uint8Array(await (await env.POD_BUCKET.get(file!.r2_key))!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect((await history()).map((h) => h.created_at)).toEqual(["2026-03-01T15:59:07Z", "2026-03-01T15:59:07Z"]);
  });

  test("a Google Form case gets the day it was sent, and the same answer twice stays one case", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const responseId = crypto.randomUUID();
    const call = () => putIn("POST", "/api/assr-form-intake", JSON.stringify({ response_id: responseId, values: { "Issue Description": "Made-up issue" } }), { "X-Intake-Key": FORM_KEY, "Content-Type": "application/json" });
    const first = await call();
    const { id } = await first.json<{ id: number }>();
    expect(first.status).toBe(201);
    expect(await (await call()).json()).toMatchObject({ duplicate: true, id });
    const made = await env.DB.prepare(`SELECT complained_date, created_at, stage_entered_at FROM assr_cases WHERE id = ?`).bind(id).first();
    expect(made).toEqual({ complained_date: "2026-03-01", created_at: "2026-03-01T15:59:07Z", stage_entered_at: ARRIVED });
  });

  test("a visit date of the sheet carries its time, and never replaces what somebody changed since", async () => {
    for (const leg of ["pickup", "inspection", "delivery"]) await env.DB.prepare(`ALTER TABLE assr_cases ADD COLUMN ${leg}_cancelled_at TEXT`).run().catch(() => {});
    const at = async (when: string) => { await env.DB.prepare(`UPDATE assr_cases SET updated_at = ? WHERE id = ?`).bind(when, caseId).run(); };
    const { assr_no } = (await env.DB.prepare(`SELECT assr_no FROM assr_cases WHERE id = ?`).bind(caseId).first<{ assr_no: string }>())!;
    const plan = async (updates: { job: string; date: string }[]) => (await (await putIn("POST", "/api/assr-form-intake/delivery-dates", JSON.stringify({ updates: updates.map((u) => ({ ...u, assr_no })) }), { "X-Intake-Key": FORM_KEY, "Content-Type": "application/json" })).json<{ results: unknown[] }>()).results;
    await at("2026-03-01 09:00:00");
    expect(await plan([{ job: "PICKUP", date: "2026/03/05" }, { job: "SERVICE", date: "2026/03/09" }])).toMatchObject([{ ok: true }, { ok: true }]);
    expect((await history()).map((h) => h.created_at)).toEqual(["2026-03-01T15:59:07Z", "2026-03-01T15:59:07Z"]);
    await at("2026-03-01 16:30:00");
    expect(await plan([{ job: "PICKUP", date: "2026/03/05" }, { job: "SERVICE", date: "2026/03/10" }])).toMatchObject([{ ok: true, unchanged: true }, { skipped: "changed_later" }]);
  });
});
