// Security audit ERP-05/06 (2026-12-15): project files.
//   ERP-05 a schedule "photo" could be registered with ANY bucket key and ANY
//          content type, then served inline, unauthenticated, from the ERP
//          origin through the public region-calendar link (stored XSS), and
//          deleting the photo deleted whatever key it named.
//   ERP-06 GET /api/projects/attachments/:key served every key that was not on
//          a deny-list, across companies.
import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import projects from "../src/routes/projects";
import { streamScheduleFile } from "../src/services/shareCalendar";
import { refuseProjectFileKey } from "../src/routes/lib/project-company-gate";
import { safeFileHeaders } from "../src/lib/safe-file-response";

type Row = Record<string, unknown> | null;

function fakeEnv(answer: (sql: string, binds: unknown[]) => Row, objectType = "image/jpeg") {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => { calls.push({ sql, binds }); return answer(sql, binds); },
    all: async () => { calls.push({ sql, binds }); const r = answer(sql, binds); return { results: r ? [r] : [] }; },
    run: async () => { calls.push({ sql, binds }); return { meta: { changes: 1, last_row_id: 99 } }; },
  });
  const bucket = {
    get: vi.fn(async () => ({ body: new Blob(["<script>alert(1)</script>"]).stream(), httpMetadata: { contentType: objectType } })),
    head: vi.fn(async () => ({ httpMetadata: { contentType: objectType } })),
    delete: vi.fn(async () => undefined),
    put: vi.fn(async () => undefined),
  };
  return { env: { DB: { prepare: (sql: string) => stmt(sql, []) }, POD_BUCKET: bucket }, calls, bucket };
}

const writer = {
  id: 5, name: "Office", email: "o@test.local", role_name: "Staff", position_id: null, position_name: null, position_policy: null,
  permissions: ["projects.write", "projects.read"], permissions_set: new Set(["projects.write", "projects.read"]),
  page_access: { "projects.list": "full" },
};

function call(env: unknown, user: unknown, path: string, init: RequestInit = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, user as never);
    await next();
  });
  app.route("/api/projects", projects as never);
  return app.request(path, init, env as never);
}

describe("ERP-05: registering a phase photo", () => {
  test("a key outside this event's phase folder is refused", async () => {
    const { env, calls } = fakeEnv(() => ({ id: 12 }));
    const res = await call(env, writer, "/api/projects/12/phase-photos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phase: "schedule", r2_key: "mail/2990/secret.pdf", content_type: "text/html" }),
    });
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.sql.includes("INSERT INTO project_phase_photos"))).toBe(false);
  });

  test("the stored type is the bucket's, never the one the client sent", async () => {
    const { env, calls } = fakeEnv(() => ({ id: 12 }), "image/png");
    const res = await call(env, writer, "/api/projects/12/phase-photos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phase: "schedule", r2_key: "project-phase-photos/12/schedule/1-a.png", content_type: "text/html" }),
    });
    expect(res.status).toBe(200);
    const insert = calls.find((c) => c.sql.includes("INSERT INTO project_phase_photos"))!;
    expect(insert.binds[3]).toBe("image/png");
  });

  test("deleting a photo row that names a foreign key leaves that object alone", async () => {
    const { env, bucket } = fakeEnv((sql) =>
      sql.includes("FROM project_phase_photos") ? { project_id: 12, phase: "schedule", uploaded_by: 5, r2_key: "hr-punch/1/selfie.jpg" } : null);
    const res = await call(env, writer, "/api/projects/phase-photos/7", { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(bucket.delete).not.toHaveBeenCalled();
  });
});

describe("ERP-05: the public schedule link", () => {
  test("a row naming another module's key is not served", async () => {
    const { env, bucket } = fakeEnv(() => ({ r2_key: "mail/1/x.pdf", caption: null, content_type: "application/pdf" }));
    expect(await streamScheduleFile(env as never, 12, "s7", false)).toBeNull();
    expect(bucket.get).not.toHaveBeenCalled();
  });

  test("an HTML object is served as a sandboxed download, never inline HTML", async () => {
    const { env } = fakeEnv(() => ({ r2_key: "project-phase-photos/12/schedule/1-a.jpg", caption: "plan", content_type: "text/html" }), "text/html");
    const res = (await streamScheduleFile(env as never, 12, "s7", false))!;
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  test("a real image still opens inline", async () => {
    const { env } = fakeEnv(() => ({ r2_key: "project-phase-photos/12/schedule/1-a.jpg", caption: "plan", content_type: "image/jpeg" }));
    const res = (await streamScheduleFile(env as never, 12, "s7", false))!;
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("Content-Disposition")).toMatch(/^inline;/);
  });
});

describe("ERP-06: GET /api/projects/attachments/:key", () => {
  test("another company's MRP snapshot is not served", async () => {
    const { env, bucket } = fakeEnv(() => ({ ok: 1 }));
    const res = await call(env, writer, "/api/projects/attachments/mrp-list-snapshot/2.json");
    expect(res.status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
  });

  test("a project file is served with safe headers and no shared cache", async () => {
    const { env } = fakeEnv(() => ({ ok: 1, project_id: 12, pic_id: null, created_by: null }), "text/html");
    const res = await call(env, writer, "/api/projects/attachments/projects/12/defect-1.jpg");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(res.headers.get("Cache-Control")).toMatch(/^private/);
  });

  test("a caller with neither the Projects page nor a crew seat gets nothing", async () => {
    const { env } = fakeEnv((sql) => (sql.includes("SELECT 1 AS ok") ? { ok: 1 } : null));
    const outsider = { ...writer, page_access: {}, permissions: [], permissions_set: new Set<string>() };
    const c = { env, get: (k: string) => (k === "user" ? outsider : undefined), json: (b: unknown, s?: number) => new Response(JSON.stringify(b), { status: s ?? 200 }) };
    expect((await refuseProjectFileKey(c as never, "projects/12/defect-1.jpg"))?.status).toBe(404);
  });

  test.each(["brands/logo-1.png", "slips/abc.jpg", "so-items/1.jpg", "user/3/avatar.jpg"])("%s is not a project file", async (key) => {
    const { env } = fakeEnv(() => ({ ok: 1 }));
    const c = { env, get: (k: string) => (k === "user" ? writer : undefined), json: (b: unknown, s?: number) => new Response(JSON.stringify(b), { status: s ?? 200 }) };
    expect((await refuseProjectFileKey(c as never, key))?.status).toBe(404);
  });
});

describe("safeFileHeaders", () => {
  test("only script-free types keep their type and may open inline", () => {
    expect(safeFileHeaders("image/svg+xml", "inline", (k) => k)["Content-Type"]).toBe("application/octet-stream");
    expect(safeFileHeaders("application/pdf; charset=binary", "inline", (k) => k)).toMatchObject({ "Content-Type": "application/pdf", "Content-Disposition": "inline" });
    expect(safeFileHeaders(null, "inline", (k) => k)["Content-Disposition"]).toBe("attachment");
  });
});
