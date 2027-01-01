import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeBucket } from "./helpers/fakeBucket";
import type { Env } from "../src/types";
import worker, { app } from "../src/index";
import { classifyAttachmentKey } from "../src/routes/lib/project-company-gate";
import { arrivalSqlTime, arrivalStamp } from "../src/lib/kept-arrival";
import { FIRST_PROVISIONAL } from "../src/lib/kept-calls";
import { failedAnswers, heldCounts, MAYBE_DONE, settleFailed } from "../src/lib/system-upgrade-held";

const FORM_KEY = "made-up-form-key";
const SHEET_KEY = "made-up-sheet-key";
const SHEET_2990 = "made-up-sheet-key-2990";
const LINK = "L".repeat(32);
const MIN = 60_000;

let n = 0;
let code = "";
let store = fakeBucket();
let closed = true;
let givenLinks = new Set([LINK]);
let erp: (request: Request, env: Env) => Promise<Response> | Response = () => Response.json({ ok: true });
const arrived: { method: string; path: string; key: string | null; auth: string | null; at: string | undefined; body: Uint8Array }[] = [];
const later: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { later.push(p); }, passThroughOnException: () => {} } as unknown as ExecutionContext;
const database = {
  prepare: (sql: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => { bound = values; return statement; },
      first: async () => (sql.includes("SELECT 1 AS ok") ? { ok: 1 } : sql.includes("AS given") && givenLinks.has(String(bound[0])) ? { given: 1 } : null),
    };
    return statement;
  },
};
const env = (extra: Partial<Env> = {}) => ({
  POD_BUCKET: store.bucket, SYSTEM_UPGRADE_CODE: code, SYSTEM_UPGRADE_HOLD_KEYS: `1:${Buffer.alloc(32, 7).toString("base64")}`,
  FORM_INTAKE_KEY: FORM_KEY, SHEET_SYNC_KEY: SHEET_KEY, SHEET_SYNC_KEY_2990: SHEET_2990, DB: database as unknown as D1Database, ...extra,
}) as Env;
const send = (method: string, path: string, body: BodyInit | null, headers: Record<string, string>, extra: Partial<Env> = {}) =>
  worker.fetch(new Request(`https://api.test${path}`, { method, body, headers }), env(extra), ctx);
const json = (method: string, path: string, body: unknown, headers: Record<string, string>) =>
  send(method, path, JSON.stringify(body), { "Content-Type": "application/json", ...headers });
const files = (part: string) => [...store.files].filter(([k]) => k.includes(`/${code}/${part}`));
async function reopen() {
  closed = false;
  vi.setSystemTime(Date.now() + 2 * MIN);
}
async function putBack() {
  await worker.scheduled({ cron: "*/2 * * * *", scheduledTime: Date.now(), noRetry: () => {} } as unknown as ScheduledController, env(), ctx);
  await Promise.all(later);
}
const form = (responseId = "r1") => json("POST", "/api/assr-form-intake", { response_id: responseId, values: { "Issue Description": "Made-up issue" } }, { "X-Intake-Key": FORM_KEY });
const sheet = (rows: unknown[], key = SHEET_KEY) => json("POST", "/api/delivery-sheet/updates", { updates: rows }, { "X-Intake-Key": key });
const comment = (text: string) => json("POST", "/api/portal/case/comments", { text }, { Authorization: `Bearer ${LINK}` });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2030-03-01T15:59:00.000Z") + n * 60 * MIN });
  n += 1;
  code = `K${n}-TEST`.padStart(7, "A");
  store = fakeBucket();
  closed = true;
  givenLinks = new Set([LINK]);
  arrived.length = 0;
  erp = () => Response.json({ ok: true });
  const startsAt = Date.now() - 10 * MIN;
  vi.stubGlobal("fetch", async () => Response.json({
    v: 1, systems: { [code]: closed
      ? { changedAt: startsAt, on: true, windowId: "w", startsAt: new Date(startsAt).toISOString(), serverClosesAt: new Date(startsAt + 90_000).toISOString(), expectedEndAt: null, note: { en: "" } }
      : { changedAt: startsAt + 1, on: false } },
  }));
  vi.spyOn(app, "fetch").mockImplementation(async (request, own) => {
    const r = request as Request;
    const url = new URL(r.url);
    const copy = r.clone();
    arrived.push({
      method: r.method, path: url.pathname + url.search, key: r.headers.get("X-Intake-Key"), auth: r.headers.get("Authorization"),
      at: (own as Env).KEPT_ARRIVED_AT, body: new Uint8Array(await copy.arrayBuffer()),
    });
    return erp(r, own as Env);
  });
  for (const say of ["error", "log", "warn"] as const) vi.spyOn(console, say).mockImplementation(() => {});
});
afterEach(() => {
  for (const key of store.files.keys()) expect(classifyAttachmentKey(key), key).toEqual({ kind: "foreign" });
  later.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the time a kept call arrived, in the two ways the tables hold it", () => {
  const kept = { KEPT_ARRIVED_AT: "2030-03-01T15:59:07.123Z" };
  expect([arrivalStamp(kept), arrivalSqlTime(kept)]).toEqual(["2030-03-01T15:59:07Z", "2030-03-01 15:59:07"]);
});

describe("the Google Form of Service Cases", () => {
  const photo = (id: number, bytes: Uint8Array<ArrayBuffer>) =>
    send("POST", `/api/assr-form-intake/attachments?case_id=${id}&name=a.jpg`, bytes, { "X-Intake-Key": FORM_KEY, "Content-Type": "image/jpeg" });

  test("is accepted while closed, with its photos, and becomes one case with its own time and its photos on it", async () => {
    const sentAt = new Date().toISOString();
    const said = await form();
    const { id, ...rest } = await said.json<{ id: number }>();
    expect(said.status).toBe(201);
    expect(rest).toEqual({ ok: true, held: true });
    expect(id).toBeGreaterThanOrEqual(FIRST_PROVISIONAL);
    const big = crypto.getRandomValues(new Uint8Array(65_536));
    const bytes = new Uint8Array(5 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i += big.length) bytes.set(big, i);
    vi.setSystemTime(Date.now() + 5);
    expect((await photo(id, bytes)).status).toBe(201);
    expect(arrived).toHaveLength(0);
    expect(files("files/")).toHaveLength(2);
    expect(JSON.stringify(files("held/"))).not.toMatch(/Made-up issue|made-up-form-key/);

    await reopen();
    erp = (r) => Response.json(new URL(r.url).pathname.endsWith("/attachments") ? { ok: true, id: 5 } : { ok: true, id: 77, assr_no: "MADE-UP" }, { status: 201 });
    await putBack();
    expect(arrived.map((a) => a.path)).toEqual(["/api/assr-form-intake", "/api/assr-form-intake/attachments?case_id=77&name=a.jpg"]);
    expect(arrived[0]).toMatchObject({ key: FORM_KEY, at: sentAt });
    expect(Buffer.from(arrived[1].body).equals(Buffer.from(bytes))).toBe(true);
    expect([files("held/").length, files("files/").length, files("failed/").length]).toEqual([0, 0, 0]);
  });

  test("a photo sent after the opening, for the number given while closed, still finds its case", async () => {
    const { id } = await (await form()).json<{ id: number }>();
    await reopen();
    erp = () => Response.json({ ok: true, id: 78 }, { status: 201 });
    await putBack();
    expect((await photo(id, new Uint8Array([1, 2, 3]))).status).toBe(201);
    await putBack();
    expect(arrived.map((a) => a.path)).toEqual(["/api/assr-form-intake", "/api/assr-form-intake/attachments?case_id=78&name=a.jpg"]);
  });

  test("when the case could not be made, the photo goes to a person with it, and both go in once the person tries again", async () => {
    const { id } = await (await form()).json<{ id: number }>();
    vi.setSystemTime(Date.now() + 5);
    await photo(id, new Uint8Array([1]));
    await reopen();
    erp = () => Response.json({ error: "broken" }, { status: 500 });
    await putBack();
    const waiting = await failedAnswers(env(), code);
    expect(waiting.map((w) => w.call?.door)).toEqual(["form-case", "form-file"]);
    expect(files("files/")).toHaveLength(1);
    erp = () => Response.json({ ok: true, id: 79 }, { status: 201 });
    for (const w of waiting) await settleFailed(env(), code, w.id, true);
    await putBack();
    expect(arrived.at(-1)?.path).toContain("case_id=79");
    expect(await heldCounts(env(), code)).toEqual({ held: 0, failed: 0 });
  });

  test("a wrong key and a call nobody can read are not kept", async () => {
    expect((await json("POST", "/api/assr-form-intake", { values: {} }, { "X-Intake-Key": "guess" })).status).toBe(503);
    expect((await json("POST", "/api/assr-form-intake", { row: 4 }, { "X-Intake-Key": FORM_KEY })).status).toBe(400);
    expect(files("held/")).toHaveLength(0);
  });

  test("a file larger than the door takes is refused as always, and nothing of it stays", async () => {
    const res = await send("PUT", "/api/portal/case/attachments?ext=jpg", new Uint8Array(10 * 1024 * 1024 + 1), { Authorization: `Bearer ${LINK}` });
    expect(res.status).toBe(413);
    expect([files("files/").length, files("held/").length]).toEqual([0, 0]);
  });
});

describe("the Delivery sheet", () => {
  test("each row is answered so the script marks it done, and the rows go in in their order", async () => {
    const res = await sheet([{ DocNo: "MADE-1", Remark4: "a" }, { DocNo: "" }, { DocNo: "MADE-2", ExpiryDate: "not a day" }]);
    expect(await res.json()).toEqual({
      count: 3, written: 1, results: [{ DocNo: "MADE-1", ok: true, held: true }, { DocNo: "", skipped: "no_doc_no" }, { DocNo: "MADE-2", skipped: "bad_date" }],
    });
    vi.setSystemTime(Date.now() + 5);
    await sheet([{ DocNo: "2990-MADE", Remark4: "b" }], SHEET_2990);
    await reopen();
    vi.setSystemTime(Date.now() + 5);
    expect(await (await sheet([{ DocNo: "MADE-1", Remark4: "later" }])).json()).toMatchObject({ written: 1, results: [{ held: true }] });
    expect(arrived).toHaveLength(0);
    erp = async (r) => {
      const { updates } = await r.json<{ updates: { DocNo: string }[] }>();
      return Response.json({ results: updates.map((u) => (u.DocNo.includes("MADE") && u.DocNo !== "MADE-2" ? { ok: true } : { skipped: "bad_date" })) });
    };
    await putBack();
    expect(arrived.map((a) => [a.key, (JSON.parse(new TextDecoder().decode(a.body)) as { updates: unknown[] }).updates.length])).toEqual([[SHEET_KEY, 3], [SHEET_2990, 1], [SHEET_KEY, 1]]);
    expect(await heldCounts(env(), code)).toEqual({ held: 0, failed: 0 });
    await sheet([{ DocNo: "MADE-1", Remark4: "straight in" }]);
    expect(arrived).toHaveLength(4);
  });

  test("only the rows that did not go in are tried again, then wait for a person", async () => {
    await sheet([{ DocNo: "MADE-1", Remark4: "a" }, { DocNo: "UNKNOWN", Remark4: "b" }]);
    await reopen();
    erp = async (r) => Response.json({ results: (await r.json<{ updates: { DocNo: string }[] }>()).updates.map((u) => (u.DocNo === "MADE-1" ? { ok: true } : { skipped: "no_order" })) });
    await putBack();
    await putBack();
    expect(arrived.map((a) => (JSON.parse(new TextDecoder().decode(a.body)) as { updates: { DocNo: string }[] }).updates.map((u) => u.DocNo))).toEqual([["MADE-1", "UNKNOWN"], ["UNKNOWN"]]);
    const [item] = await failedAnswers(env(), code);
    expect(item).toMatchObject({ why: "The order was not found.", body: null, call: { door: "sheet" } });
  });

  test("an order somebody changed in the ERP afterwards goes to a person at once", async () => {
    await sheet([{ DocNo: "MADE-1", Remark4: "a" }]);
    await reopen();
    erp = () => Response.json({ results: [{ skipped: "changed_later" }] });
    await putBack();
    expect((await failedAnswers(env(), code))[0].why).toBe("Somebody changed this order after the sheet did. Nothing was overwritten.");
  });
});

describe("visit dates of service cases from the sheet", () => {
  const visits = (rows: unknown[], key = SHEET_KEY) => json("POST", "/api/assr-form-intake/delivery-dates", { updates: rows }, { "X-Intake-Key": key });

  test("are kept in order, and only a case that is not there goes to a person", async () => {
    expect((await visits([], SHEET_KEY)).status).toBe(400);
    expect((await visits([{ assr_no: "MADE-1" }], SHEET_2990)).status).toBe(503);
    expect(await (await visits([{ assr_no: "MADE-1", job: "pickup", date: "2/3/2030" }, { assr_no: "GONE", job: "SERVICE", date: "2030-03-04" }, { assr_no: "MADE-2", job: "OTHER", date: "2030-03-04" }])).json()).toEqual({
      ok: true, results: [{ assr_no: "MADE-1", ok: true, held: true, sched_pickup_date: "2030-03-02" }, { assr_no: "GONE", ok: true, held: true, sched_delivery_date: "2030-03-04" }, { assr_no: "MADE-2", skipped: "bad_input" }],
    });
    await reopen();
    expect(await (await visits([{ assr_no: "MADE-1", job: "PICKUP", date: "2030-03-09" }], FORM_KEY)).json()).toMatchObject({ results: [{ held: true }] });
    erp = async (r) => Response.json({ ok: true, results: (await r.json<{ updates: { assr_no: string; job: string }[] }>()).updates.map((u) => (u.job === "OTHER" ? { skipped: "bad_input" } : u.assr_no === "GONE" ? { skipped: "no_case" } : { ok: true })) });
    await putBack();
    await putBack();
    const sent = arrived.map((a) => (JSON.parse(new TextDecoder().decode(a.body)) as { updates: { assr_no: string; date: string }[] }).updates.map((u) => `${u.assr_no} ${u.date}`));
    expect(sent).toEqual([["MADE-1 2/3/2030", "GONE 2030-03-04", "MADE-2 2030-03-04"], ["GONE 2030-03-04"], ["MADE-1 2030-03-09"]]);
    expect(arrived.every((a) => a.key === SHEET_KEY)).toBe(true);
    const [item] = await failedAnswers(env(), code);
    expect(item).toMatchObject({ why: "The service case was not found.", call: { door: "case-dates" } });
  });

  test("one changed in the ERP since goes to a person, with nothing to try again", async () => {
    await visits([{ assr_no: "MADE-1", job: "PICKUP", date: "2030-03-02" }]);
    await reopen();
    erp = async () => Response.json({ ok: true, results: [{ assr_no: "MADE-1", skipped: "changed_later" }] });
    await putBack();
    expect(arrived).toHaveLength(1);
    expect((await failedAnswers(env(), code))[0]).toMatchObject({ why: "Somebody changed this service case after the sheet did. Nothing was overwritten." });
  });
});

describe("pages of customers and suppliers", () => {
  test("a comment, a photo, a rating and a supplier's word are kept and put in with their time", async () => {
    const sentAt = new Date().toISOString();
    expect(await (await comment("Made-up words")).json()).toMatchObject({ ok: true, held: true });
    expect((await json("POST", `/api/survey/${LINK}`, { rating: 5 }, {})).status).toBe(200);
    expect((await json("POST", `/api/survey/${LINK}`, { rating: 9 }, {})).status).toBe(400);
    expect((await send("PUT", "/api/portal/case/attachments?ext=jpg", new Uint8Array([7]), { Authorization: `Bearer ${LINK}`, "Content-Type": "image/jpeg" })).status).toBe(200);
    expect((await json("POST", "/api/supplier-portal/quote", { labour: 1, materials: 2 }, { Authorization: `Bearer ${LINK}` })).status).toBe(200);
    expect(JSON.stringify(files("held/"))).not.toMatch(/Made-up words|LLLL/);
    await reopen();
    await putBack();
    expect(arrived.map((a) => a.path).sort()).toEqual(["/api/portal/case/attachments?ext=jpg", "/api/portal/case/comments", "/api/supplier-portal/quote", `/api/survey/${LINK}`]);
    expect(arrived.every((a) => a.at === sentAt && (a.path.includes("survey") || a.auth === `Bearer ${LINK}`))).toBe(true);
  });

  test("a link nobody was given is not kept or is dropped, and never reaches the list for a person", async () => {
    expect((await json("POST", "/api/portal/case/comments", { text: "x" }, { Authorization: "Bearer short" })).status).toBe(503);
    await comment("guessing");
    givenLinks = new Set();
    await reopen();
    await putBack();
    expect(arrived).toHaveLength(0);
    expect(await heldCounts(env(), code)).toEqual({ held: 0, failed: 0 });
  });

  test("a server that stopped in the middle does not write it twice: a person looks", async () => {
    await comment("once");
    await reopen();
    const [[key, file]] = files("held/");
    store.files.set(key, { ...file, text: JSON.stringify({ ...JSON.parse(file.text) as object, started: true }) });
    await putBack();
    expect(arrived).toHaveLength(0);
    const [item] = await failedAnswers(env(), code);
    expect(item.why).toBe(MAYBE_DONE);
    await settleFailed(env(), code, item.id, true);
    await putBack();
    expect(arrived).toHaveLength(1);
  });

  test("one address cannot fill the box", async () => {
    vi.setSystemTime(Date.now() + 16 * MIN);
    const said: number[] = [];
    for (let i = 0; i < 42; i += 1) said.push((await comment(`n${i}`)).status);
    expect([said.filter((s) => s === 200).length, said.at(-1)]).toEqual([40, 429]);
  });

  test("when it cannot be kept the sender is told so", async () => {
    vi.setSystemTime(Date.now() + 16 * MIN);
    const refused = await send("POST", "/api/portal/case/comments", JSON.stringify({ text: "x" }), { Authorization: `Bearer ${LINK}` }, { SYSTEM_UPGRADE_HOLD_KEYS: "" });
    expect(refused.status).toBe(503);
    expect((await refused.json<{ code: string }>()).code).toBe("SYSTEM_UPGRADE");
  });

  test("while open nothing is kept and nothing is slower: the call goes straight in", async () => {
    await reopen();
    await comment("the first one also saves what the hub said");
    const reads = store.state.reads;
    await comment("straight in");
    expect(arrived).toHaveLength(2);
    expect(store.state.reads).toBe(reads);
  });
});

test("guests still book a meeting room: the booking is kept by the IT Hub", async () => {
  expect((await json("POST", "/api/public/meetings/links/abc-123456/book", {}, {})).status).toBe(200);
  expect(arrived).toHaveLength(1);
});
