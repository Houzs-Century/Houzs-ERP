import { describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import projects from "../src/routes/projects";
import { streamPlanFile, streamScheduleFile } from "../src/services/shareCalendar";

type Row = Record<string, unknown> | null;

function fakeEnv(answer: (sql: string) => Row, objectType: string | null = "image/jpeg") {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => { calls.push({ sql, binds }); return answer(sql); },
    all: async () => { calls.push({ sql, binds }); const r = answer(sql); return { results: r ? [r] : [] }; },
    run: async () => { calls.push({ sql, binds }); return { meta: { changes: 1, last_row_id: 99 } }; },
  });
  const object = objectType === null ? null : { httpMetadata: { contentType: objectType } };
  const bucket = {
    get: vi.fn(async () => (object ? { ...object, body: new Blob(["x"]).stream() } : null)),
    head: vi.fn(async () => object),
    delete: vi.fn(async () => undefined),
  };
  return { env: { DB: { prepare: (sql: string) => stmt(sql, []) }, POD_BUCKET: bucket }, calls, bucket };
}

const writer = {
  id: 5, name: "Office", position_id: null,
  permissions: ["projects.write", "projects.read"], permissions_set: new Set(["projects.write", "projects.read"]),
  page_access: { "projects.list": "full" },
};

function call(env: unknown, path: string, init: RequestInit) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user" as never, writer as never);
    await next();
  });
  app.route("/api/projects", projects as never);
  return app.request(path, init, env as never);
}

const register = (env: unknown, r2_key: string, content_type = "image/png") =>
  call(env, "/api/projects/12/phase-photos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phase: "schedule", r2_key, content_type }),
  });

const inserted = (calls: { sql: string; binds: unknown[] }[]) => calls.find((c) => c.sql.includes("INSERT INTO project_phase_photos"));

describe("a phase photo is attached only from the event's own folder", () => {
  test.each(["slips/2026/01/a.jpg", "project-phase-photos/13/schedule/1.png", "project-phase-photos/12/setup/1.png", "project-phase-photos/12/schedule/../../x.png"])("%s is refused", async (key) => {
    const { env, calls } = fakeEnv(() => ({ id: 12 }));
    const res = await register(env, key);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/upload it again/);
    expect(inserted(calls)).toBeUndefined();
  });

  test("the stored type is kept, not the one the request names", async () => {
    const { env, calls } = fakeEnv(() => ({ id: 12 }), "image/heic");
    expect((await register(env, "project-phase-photos/12/schedule/1.heic", "text/html")).status).toBe(200);
    expect(inserted(calls)!.binds[3]).toBe("image/heic");
  });

  test.each(["text/html", "image/svg+xml"])("a stored %s object is refused", async (type) => {
    const { env, calls } = fakeEnv(() => ({ id: 12 }), type);
    expect((await register(env, "project-phase-photos/12/schedule/1.png")).status).toBe(400);
    expect(inserted(calls)).toBeUndefined();
  });

  test("a key with nothing stored under it is refused", async () => {
    const { env } = fakeEnv(() => ({ id: 12 }), null);
    expect((await register(env, "project-phase-photos/12/schedule/1.png")).status).toBe(400);
  });

  test("removing a crew delivery photo leaves the delivery's own file in storage", async () => {
    const { env, bucket } = fakeEnv((sql) =>
      sql.includes("FROM project_phase_photos") ? { project_id: 12, phase: "setup", uploaded_by: 5, r2_key: "slips/2026/01/pod.jpg" } : null);
    expect((await call(env, "/api/projects/phase-photos/7", { method: "DELETE" })).status).toBe(200);
    expect(bucket.delete).not.toHaveBeenCalled();
  });

  test("removing the event's own upload removes the file", async () => {
    const { env, bucket } = fakeEnv((sql) =>
      sql.includes("FROM project_phase_photos") ? { project_id: 12, phase: "setup", uploaded_by: 5, r2_key: "project-phase-photos/12/setup/1.jpg" } : null);
    expect((await call(env, "/api/projects/phase-photos/7", { method: "DELETE" })).status).toBe(200);
    expect(bucket.delete).toHaveBeenCalledWith("project-phase-photos/12/setup/1.jpg");
  });
});

describe("public schedule and floor plan files", () => {
  const scheduleRow = (r2_key: string) => () => ({ r2_key, caption: "plan", content_type: "image/jpeg" });

  test("a schedule row pointing outside the event's folder is not served", async () => {
    const { env, bucket } = fakeEnv(scheduleRow("slips/1.jpg"));
    expect(await streamScheduleFile(env as never, 12, "s7", false)).toBeNull();
    expect(bucket.get).not.toHaveBeenCalled();
  });

  test("a page-like object is not served", async () => {
    const { env } = fakeEnv(scheduleRow("project-phase-photos/12/schedule/1.jpg"), "text/html");
    expect(await streamScheduleFile(env as never, 12, "s7", false)).toBeNull();
  });

  test("the event's own picture is served", async () => {
    const { env } = fakeEnv(scheduleRow("project-phase-photos/12/schedule/1.jpg"));
    expect((await streamScheduleFile(env as never, 12, "s7", false))!.status).toBe(200);
  });

  test("a plan file is served only from its own task's folder", async () => {
    const own = fakeEnv(() => ({ r2_key: "task-attach/4/1.pdf", item_id: 4, file_name: "p.pdf", content_type: "application/pdf" }), "application/pdf");
    expect((await streamPlanFile(own.env as never, 12, "t7", "blank", false))!.status).toBe(200);
    const other = fakeEnv(() => ({ r2_key: "mail/1/x.pdf", item_id: 4, file_name: "p.pdf", content_type: "application/pdf" }), "application/pdf");
    expect(await streamPlanFile(other.env as never, 12, "t7", "blank", false)).toBeNull();
    const legacy = fakeEnv(() => ({ r2_key: "projects/13/floorplan-1.pdf", file_name: "p.pdf", content_type: "application/pdf" }), "application/pdf");
    expect(await streamPlanFile(legacy.env as never, 12, "l7", "blank", false)).toBeNull();
  });
});
