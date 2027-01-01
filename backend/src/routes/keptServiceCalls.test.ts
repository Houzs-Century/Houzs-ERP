import { Hono } from "hono";
import { beforeEach, expect, test, vi } from "vitest";
import { fakeBucket } from "../../tests/helpers/fakeBucket";
import { FIRST_PROVISIONAL, type KeptCall } from "../lib/kept-calls";
import { holdCall, holdFile, newItem, putBackHeld } from "../lib/system-upgrade-held";
import type { Env } from "../types";
import keptServiceCalls from "./keptServiceCalls";

const audited = vi.hoisted(() => vi.fn());
vi.mock("../services/audit", () => ({ audit: audited }));
vi.mock("../middleware/auth", () => ({ requirePermission: () => async (_c: unknown, next: () => Promise<void>) => { await next(); } }));

const CODE = "HC-TEST";
const LINK = "L".repeat(32);
const found = { id: 5, assr_no: "MADE-UP-1", company_id: 2, supplier_quote_at: null as string | null, supplier_service_note: null };
let env: Env;
let made = 0;

beforeEach(() => {
  found.supplier_quote_at = null;
  audited.mockReset();
  env = {
    POD_BUCKET: fakeBucket().bucket, SYSTEM_UPGRADE_CODE: CODE, SYSTEM_UPGRADE_HOLD_KEYS: `1:${Buffer.alloc(32, 7).toString("base64")}`,
    DB: { prepare: () => ({ bind: (key: unknown) => ({ first: async () => (key === LINK || key === 5 ? found : null) }) }) },
  } as unknown as Env;
});

const ask = (path: string, allowed = [1, 2], method = "GET") => {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("allowedCompanyIds", allowed);
    c.set("companies", [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }]);
    await next();
  });
  app.route("/", keptServiceCalls);
  return app.request(path, { method }, env);
};
type Row = { id: string; what: string; orders: string[]; details: unknown[]; file: boolean; retry: boolean };
const rows = async (allowed?: number[]) => (await (await ask("/", allowed)).json<{ rows: Row[] }>()).rows;
const call = (more: Partial<KeptCall>): KeptCall => ({
  door: "customer-page", method: "POST", path: "/api/portal/case/comments", type: "application/json", body: null, file: null, link: LINK, provisional: null, sheetCompany: null, ...more,
});
async function needsAPerson(kept: KeptCall, bytes: Uint8Array<ArrayBuffer> | null = null) {
  const item = { ...newItem(), id: newItem().id.replace(/^.{24}/, new Date(1_900_000_000_000 + (made += 1)).toISOString()) };
  const file = bytes ? await holdFile(env, CODE, item.id, new Blob([bytes]).stream(), 1_000) : null;
  await holdCall(env, CODE, item, { ...kept, file });
  await putBackHeld(env, CODE, async () => true, {
    refsOf: () => [], apply: async () => ({ finished: true }),
    calls: { refsOf: () => [], repeatable: () => false, apply: async () => ({ finished: false, why: "Made-up reason.", retry: false }) },
  });
}

test("a customer's words show with their case, only to people of that company, and go off the list once dealt with", async () => {
  await needsAPerson(call({ body: JSON.stringify({ text: "Made-up words" }) }));
  expect(await rows([1])).toEqual([]);
  const [row] = await rows([2]);
  expect(row).toMatchObject({ what: "Customer's message or photo", orders: ["MADE-UP-1"], details: [{ label: "Message", value: "Made-up words" }], retry: true, file: false });
  expect((await ask(`/${row.id}/settled`, [1], "POST")).status).toBe(404);
  expect((await ask(`/${row.id}/settled`, [2], "POST")).status).toBe(200);
  expect(await rows()).toEqual([]);
  expect(audited).toHaveBeenCalledTimes(1);
});

test("a Google Form case with no number yet goes to Houzs, with every answer of the form; its photo opens", async () => {
  await needsAPerson(call({ door: "form-case", path: "/api/assr-form-intake", link: null, provisional: FIRST_PROVISIONAL, body: JSON.stringify({ values: { "Made-up question": ["a", "b"] } }) }));
  await needsAPerson(call({ door: "form-file", path: `/api/assr-form-intake/attachments?case_id=${FIRST_PROVISIONAL}`, link: null, type: "image/jpeg" }), new Uint8Array([1, 2, 3]));
  expect(await rows([2])).toEqual([]);
  const [form, photo] = await rows([1]);
  expect(form).toMatchObject({ orders: [], details: [{ label: "Made-up question", value: "a, b" }] });
  expect(photo.file).toBe(true);
  expect((await ask(`/${photo.id}/file`, [2])).status).toBe(404);
  const res = await ask(`/${photo.id}/file`, [1]);
  expect([res.headers.get("Content-Type"), [...new Uint8Array(await res.arrayBuffer())]]).toEqual(["image/jpeg", [1, 2, 3]]);
  expect((await ask(`/${form.id}/again`, [1], "POST")).status).toBe(200);
  expect(await rows([1])).toHaveLength(1);
});

test("an older price never replaces the one already on the case", async () => {
  await needsAPerson(call({ door: "supplier-page", path: "/api/supplier-portal/quote", body: JSON.stringify({ labour: 1, materials: 2 }) }));
  found.supplier_quote_at = "2030-01-01 00:00:00";
  const [row] = await rows([2]);
  expect(row.retry).toBe(false);
  expect((await ask(`/${row.id}/again`, [2], "POST")).status).toBe(409);
});

test("a visit date names its case, which Houzs looks for", async () => {
  await needsAPerson(call({ door: "case-dates", path: "/api/assr-form-intake/delivery-dates", link: null, body: JSON.stringify({ updates: [{ assr_no: "MADE-UP-9", job: "PICKUP", date: "2030/03/02" }] }) }));
  expect(await rows([2])).toEqual([]);
  expect((await rows([1]))[0]).toMatchObject({ what: "Visit date from the Delivery sheet", orders: ["MADE-UP-9"], details: [{ label: "MADE-UP-9 pickup", value: "2030-03-02" }] });
});
