// ----------------------------------------------------------------------------
// The no-login REGION calendar (the Sabah/Sarawak transporter's link), driven
// through the real router.
//
// Owner 2026-12-10: every confirmed event in Sabah and Sarawak, whoever the
// contractor is; booth number, display floorplan and stock out transfer record
// to view and download. Each property is one a stranger holding the link could
// otherwise exploit:
//
//   · events of BOTH states appear, under any contractor, in either letter case
//   · an event in another state, or not confirmed, is absent and answers 404
//     by id — and its attachment tables are never read
//   · /floorplan serves the Display Floor Plan task only, /stockout the Stock
//     Out Transfer Record task only — a file id of the other task is 404
//   · the export carries no sales and no project_finance read, and is logged
//   · a revoked token, and a token for a region that no longer exists, are 404
//
// The database is a fake of the D1-shaped binding keyed on the SQL text.
// ----------------------------------------------------------------------------
import { storedTokenKey } from "../src/services/storedToken";
import { runAttemptSql, type AttemptStore } from "./lib/fakeAuthAttempts";
import { describe, expect, test, beforeEach } from "vitest";
import { publicRegionCalendar } from "../src/routes/publicRegionCalendar";
import type { Env } from "../src/types";

const TOKEN = "abcdefghijklmnopqrstuvwx012345_-"; // gitleaks:allow — a made-up share token for the fake database, not a credential
const REVOKED = "revokedrevokedrevokedrevoked0000";
const STALE = "staleregionstaleregionstale00000";

type Row = Record<string, unknown>;

let projects: Row[] = [];
let checklist: Row[] = [];
let taskAtts: Row[] = [];
let phasePhotos: Row[] = [];
let touched: string[] = [];
let bucketGets: string[] = [];
let exportLog: Row[] = [];

function tableOf(sql: string): string {
  const m = /(?:FROM|INTO)\s+([a-z_]+)/i.exec(sql);
  return m ? m[1] : "?";
}

const titleKey = (t: unknown) => String(t).toLowerCase().replace(/ /g, "");

function run(sql: string, args: unknown[]): Row[] {
  const table = tableOf(sql);
  touched.push(table);
  if (table === "region_share_tokens") {
    if (args[0] === TOKEN) return [{ region: "sabah-sarawak", revoked_at: null, created_at: new Date().toISOString() }];
    if (args[0] === REVOKED) return [{ region: "sabah-sarawak", revoked_at: "2026-12-01 00:00:00" }];
    if (args[0] === STALE) return [{ region: "no-such-region", revoked_at: null, created_at: new Date().toISOString() }];
    return [];
  }
  if (table === "projects") {
    if (!/lower\(trim\((p\.)?state\)\) IN \(\?, \?\)/.test(sql)) throw new Error("region route dropped the state predicate: " + sql);
    const byId = /WHERE id = \?/.test(sql);
    const states = (byId ? args.slice(1, 3) : args.slice(0, 2)) as string[];
    const live = (p: Row) => String(p.status).toLowerCase() === "confirmed" && p.archived_at == null;
    const mine = projects.filter((p) => states.includes(String(p.state ?? "").trim().toLowerCase()) && live(p));
    if (byId) return mine.filter((p) => p.id === args[0]);
    if (/substr\(p\.start_date, 1, 10\) <= \?/.test(sql)) {
      return mine.filter((p) => String(p.start_date).slice(0, 10) <= String(args[2]) && String(p.end_date ?? p.start_date).slice(0, 10) >= String(args[3]));
    }
    return mine;
  }
  if (table === "share_export_log") {
    exportLog.push({ kind: args[0], subject: args[1], token: args[2], ip: args[3], row_count: args[4] });
    return [];
  }
  if (table === "project_checklist_attachments") {
    const like = String(args[args.length - 1]).replace(/%$/, "");
    const byId = /WHERE a\.id = \?/.test(sql);
    const projectId = byId ? args[1] : args[0];
    const rows = taskAtts.filter((a) => {
      const item = checklist.find((it) => it.id === a.item_id);
      return item && item.project_id === projectId && a.archived_at == null && titleKey(item.title).startsWith(like);
    });
    return byId ? rows.filter((a) => a.id === args[0]) : rows;
  }
  if (table === "project_phase_photos") {
    if (!/phase = 'schedule'/.test(sql)) throw new Error("schedule read dropped the phase predicate: " + sql);
    const byId = /WHERE id = \?/.test(sql);
    const rows = phasePhotos.filter((ph) => ph.project_id === (byId ? args[1] : args[0]) && ph.phase === "schedule");
    return byId ? rows.filter((ph) => ph.id === args[0]) : rows;
  }
  throw new Error(`unexpected table ${table}`);
}

const attempts: AttemptStore = new Map();
let kvStore = new Map<string, string>();
const kv = {
  get: async (key: string) => kvStore.get(key) ?? null,
  put: async (key: string, value: string) => { kvStore.set(key, value); },
};

function fakeEnv(): Env {
  const DB = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => { const counted = runAttemptSql(attempts, sql, args); return counted !== undefined ? counted : (run(sql, args)[0] ?? null); },
        all: async () => ({ results: run(sql, args) }),
        run: async () => { run(sql, args); return { success: true }; },
      }),
    }),
  };
  const POD_BUCKET = {
    get: async (key: string) => {
      bucketGets.push(key);
      return {
        body: new ReadableStream({ start: (ctl) => { ctl.enqueue(new TextEncoder().encode("fake")); ctl.close(); } }),
        httpMetadata: { contentType: "image/jpeg" },
      };
    },
  };
  return { DB, POD_BUCKET, SESSION_CACHE: kv } as unknown as Env;
}

const get = (path: string) => publicRegionCalendar.request(path, {}, fakeEnv());

beforeEach(() => {
  kvStore = new Map();
  attempts.clear();
  touched = [];
  bucketGets = [];
  exportLog = [];
  const base = { archived_at: null, organizer: "HOMELOVE", event_type: "Exhibition", name: null, size_sqm: 72 };
  projects = [
    { ...base, schedule_remark: " Setup 10pm after mall closes ", id: 1, state: "Sabah", contractor: "YEN CREATIVE SDN BHD", status: "Confirmed", brand: "AKEMI", venue: "SICC", booth_no: "A12", start_date: "2026-12-11", end_date: "2026-12-13" },
    { ...base, id: 2, state: "SARAWAK", contractor: "JH CONTRACTOR", status: "confirmed", brand: "ERGOTEX", venue: "BCCK", booth_no: "B7", start_date: "2026-12-17", end_date: "2026-12-20" },
    { ...base, id: 3, state: "Sarawak", contractor: null, status: "confirmed", brand: "AKEMI", venue: "MIRI", booth_no: null, start_date: "2027-01-07", end_date: "2027-01-10" },
    { ...base, id: 4, state: "Sarawak", contractor: "YEN CREATIVE SDN BHD", status: "cancelled", brand: "AKEMI", venue: "MCCC", booth_no: "C1", start_date: "2026-12-17", end_date: "2026-12-20" },
    { ...base, id: 5, state: "Selangor", contractor: "YEN CREATIVE SDN BHD", status: "confirmed", brand: "AKEMI", venue: "SCCC", booth_no: "D4", start_date: "2026-12-18", end_date: "2026-12-20" },
    { ...base, id: 6, state: "Sabah", contractor: "JH CONTRACTOR", status: "confirmed", archived_at: "2026-11-01", brand: "AKEMI", venue: "OLD", booth_no: "E9", start_date: "2026-12-11", end_date: "2026-12-13" },
  ];
  phasePhotos = [
    { id: 900, project_id: 1, phase: "schedule", r2_key: "project-phase-photos/1/schedule/a.png", caption: "handbook.png", content_type: "image/png" },
    { id: 901, project_id: 1, phase: "setup", r2_key: "projects/1/setup.jpg", caption: "setup.jpg", content_type: "image/jpeg" },
    { id: 950, project_id: 5, phase: "schedule", r2_key: "project-phase-photos/5/schedule/a.png", caption: "selangor.png", content_type: "image/png" },
  ];
  checklist = [
    { id: 10, project_id: 1, title: "Display Floor Plan" },
    { id: 11, project_id: 1, title: "Stock Out Transfer Record" },
    { id: 12, project_id: 1, title: "Blank Floorplan" },
    { id: 50, project_id: 5, title: "Display Floor Plan" },
  ];
  taskAtts = [
    { id: 100, item_id: 10, r2_key: "projects/1/display.jpg", file_name: "display.jpg", content_type: "image/jpeg", size_bytes: 10, archived_at: null },
    { id: 101, item_id: 11, r2_key: "projects/1/stockout.jpg", file_name: "stockout.jpg", content_type: "image/jpeg", size_bytes: 20, archived_at: null },
    { id: 102, item_id: 12, r2_key: "projects/1/blank.pdf", file_name: "blank.pdf", content_type: "application/pdf", size_bytes: 30, archived_at: null },
    { id: 103, item_id: 11, r2_key: "projects/1/old.jpg", file_name: "old.jpg", content_type: "image/jpeg", size_bytes: 5, archived_at: "2026-12-01" },
    { id: 500, item_id: 50, r2_key: "projects/5/display.jpg", file_name: "selangor.jpg", content_type: "image/jpeg", size_bytes: 10, archived_at: null },
  ];
});

describe("region calendar list", () => {
  test("shows every confirmed Sabah and Sarawak event, whoever the contractor is", async () => {
    const res = await get(`/${TOKEN}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { region: string; events: { eventId: number; boothNo: string | null }[] };
    expect(body.region).toBe("Sabah & Sarawak");
    expect(body.events.map((e) => e.eventId)).toEqual([1, 2, 3]);
    expect(body.events[0].boothNo).toBe("A12");
  });

  test("sends only the whitelisted event fields — no contractor, no size, no money", async () => {
    const body = (await (await get(`/${TOKEN}`)).json()) as { events: Row[] };
    expect(Object.keys(body.events[0]).sort()).toEqual(
      ["boothNo", "brand", "endDate", "eventId", "name", "organizer", "startDate", "state", "venue"],
    );
  });

  test("a revoked link, an unknown link and a link for a removed region are all 404", async () => {
    expect((await get(`/${REVOKED}`)).status).toBe(404);
    expect((await get(`/${"z".repeat(32)}`)).status).toBe(404);
    expect((await get(`/${STALE}`)).status).toBe(404);
    expect((await get(`/short`)).status).toBe(404);
  });
});

describe("region calendar event files", () => {
  test("floorplan lists the Display Floor Plan task's files only", async () => {
    const body = (await (await get(`/${TOKEN}/events/1/floorplan`)).json()) as { files: { fileId: string; fileName: string }[] };
    expect(body.files).toEqual([{ fileId: "t100", fileName: "display.jpg", contentType: "image/jpeg", sizeBytes: 10 }]);
  });

  test("stockout lists the Stock Out Transfer Record task's live files only", async () => {
    const body = (await (await get(`/${TOKEN}/events/1/stockout`)).json()) as { files: { fileId: string }[] };
    expect(body.files.map((f) => f.fileId)).toEqual(["t101"]);
  });

  test("streams a file inline, and as an attachment with ?download=1", async () => {
    const view = await get(`/${TOKEN}/events/1/stockout/t101`);
    expect(view.status).toBe(200);
    expect(view.headers.get("Content-Disposition")).toMatch(/^inline; filename="stockout\.jpg"/);
    const dl = await get(`/${TOKEN}/events/1/floorplan/t100?download=1`);
    expect(dl.headers.get("Content-Disposition")).toMatch(/^attachment; filename="display\.jpg"/);
    expect(bucketGets).toEqual(["projects/1/stockout.jpg", "projects/1/display.jpg"]);
  });

  test("a file of another task is 404 under either segment", async () => {
    expect((await get(`/${TOKEN}/events/1/floorplan/t101`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/1/stockout/t100`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/1/floorplan/t102`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/1/stockout/t103`)).status).toBe(404);
    expect(bucketGets).toEqual([]);
  });

  test("an event outside the region, cancelled or archived is 404 and its files are never read", async () => {
    for (const id of [4, 5, 6, 999]) {
      expect((await get(`/${TOKEN}/events/${id}/floorplan`)).status).toBe(404);
      expect((await get(`/${TOKEN}/events/${id}/stockout`)).status).toBe(404);
    }
    expect((await get(`/${TOKEN}/events/5/floorplan/t500`)).status).toBe(404);
    expect(touched).not.toContain("project_checklist_attachments");
    expect(bucketGets).toEqual([]);
  });
});

describe("region calendar export", () => {
  test("exports the month's region events without sales, and logs it", async () => {
    const res = await get(`/${TOKEN}/export?month=2026-12`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { region: string; rows: Row[] };
    expect(body.rows.map((r) => r.venue)).toEqual(["SICC", "BCCK"]);
    expect(body.rows.every((r) => !("totalSales" in r))).toBe(true);
    expect(touched).not.toContain("project_finance");
    expect(exportLog).toEqual([{ kind: "state", subject: "sabah-sarawak", token: await storedTokenKey(TOKEN), ip: expect.any(String), row_count: 2 }]);
  });

  test("a malformed month is a bad request", async () => {
    expect((await get(`/${TOKEN}/export?month=2026-13`)).status).toBe(400);
  });
});

describe("region calendar rate limit behind the same-origin proxy", () => {
  const PROXY_HOP = "2a06:98c0:3600::103";
  const from = (headers: Record<string, string>) => publicRegionCalendar.request(`/${TOKEN}`, { headers }, fakeEnv());
  const proxied = (visitor: string) => from({ "CF-Connecting-IP": PROXY_HOP, "X-Houzs-Client-IP": visitor });

  test("one visitor using up the limit does not lock every other visitor out", async () => {
    attempts.set("rl:region_share_read:203.0.113.9", { count: 300, window_start: Math.floor(Date.now() / 1000) });
    expect((await proxied("203.0.113.9")).status).toBe(429);
    expect((await proxied("198.51.100.4")).status).toBe(200);
  });

  test("a direct caller cannot pick its own bucket with the proxy header", async () => {
    attempts.set("rl:region_share_read:203.0.113.9", { count: 300, window_start: Math.floor(Date.now() / 1000) });
    const res = await from({ "CF-Connecting-IP": "203.0.113.9", "X-Houzs-Client-IP": "198.51.100.4" });
    expect(res.status).toBe(429);
  });

  test("the export log records the visitor, not the proxy hop", async () => {
    const res = await publicRegionCalendar.request(
      `/${TOKEN}/export?month=2026-12`,
      { headers: { "CF-Connecting-IP": PROXY_HOP, "X-Houzs-Client-IP": "198.51.100.4" } },
      fakeEnv(),
    );
    expect(res.status).toBe(200);
    expect(exportLog[0].ip).toBe("198.51.100.4");
  });
});

describe("region calendar schedule reference", () => {
  test("lists the schedule screenshots and the remark of the event, never a photo of another phase", async () => {
    const body = (await (await get(`/${TOKEN}/events/1/schedule`)).json()) as { files: Row[]; remark: string | null };
    expect(body.files).toEqual([{ fileId: "s900", fileName: "handbook.png", contentType: "image/png", sizeBytes: null }]);
    expect(body.remark).toBe("Setup 10pm after mall closes");
  });

  test("an event with neither answers an empty list and no remark", async () => {
    const body = (await (await get(`/${TOKEN}/events/2/schedule`)).json()) as { files: Row[]; remark: string | null };
    expect(body).toEqual({ files: [], remark: null });
  });

  test("streams a schedule screenshot, and refuses a setup photo or a screenshot of another event", async () => {
    const dl = await get(`/${TOKEN}/events/1/schedule/s900?download=1`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get("Content-Disposition")).toMatch(/^attachment; filename="handbook\.png"/);
    expect((await get(`/${TOKEN}/events/1/schedule/s901`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/1/schedule/s950`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/1/schedule/t100`)).status).toBe(404);
    expect(bucketGets).toEqual(["project-phase-photos/1/schedule/a.png"]);
  });

  test("an event outside the region is 404 and its schedule is never read", async () => {
    expect((await get(`/${TOKEN}/events/5/schedule`)).status).toBe(404);
    expect((await get(`/${TOKEN}/events/5/schedule/s950`)).status).toBe(404);
    expect(touched).not.toContain("project_phase_photos");
  });
});
