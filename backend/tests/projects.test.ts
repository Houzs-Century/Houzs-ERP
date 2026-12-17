import { SELF, env } from "cloudflare:test";
import { describe, expect, test, beforeEach, it } from "vitest";
import { checklistRowDone } from "../src/services/checklistProgress";
import { syncFinanceRollup } from "../src/services/projects";

// A gated document (3D Design, Display Floor Plan, Stock In/Out) is completed by
// APPROVAL and keeps status='pending', so progress must count approved as done —
// the same rule My-Pending already uses. Owner 2026-09-23: an approved 3D task
// showed its stage bullet red/overdue because progress read status alone.
describe("checklistRowDone — approved counts as done", () => {
  it("counts a done row", () => {
    expect(checklistRowDone({ status: "done", review_status: null })).toBe(true);
  });
  it("counts an APPROVED row whose status is still pending", () => {
    expect(checklistRowDone({ status: "pending", review_status: "approved" })).toBe(true);
  });
  it("does not count a row only submitted for review", () => {
    expect(checklistRowDone({ status: "pending", review_status: "pending_review" })).toBe(false);
  });
  it("does not count a plain pending row", () => {
    expect(checklistRowDone({ status: "pending", review_status: null })).toBe(false);
  });
});

// ── Test helpers ─────────────────────────────────────────────────

/**
 * Each test seeds its own admin so the FK to users(id) holds for
 * `created_by`. Using the dashboard-key escape hatch would give a
 * fake user with id=0 that has no row in `users`.
 */
let adminBearer: string;

/**
 * Insert a role + user + active session, return the bearer token a
 * test can use to authenticate as that user. Permissions are stored
 * as a JSON-encoded array; scope_to_pic forces the rep-style
 * subtree-only scope used by the audit's ACL boundary case.
 */
async function seedUser(opts: {
  email: string;
  permissions: string[];
  scopeToPic?: boolean;
  manager_id?: number | null;
  /** The member's "Can open projects" tick (owner 2026-12-10): POST /api/projects needs it. */
  canCreateProjects: boolean;
}): Promise<{ userId: number; bearer: string }> {
  // Role row. Unique name keeps multiple seeds in one test isolated.
  const roleRes = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic)
     VALUES (?, ?, ?, ?)`
  )
    .bind(
      `bd role_${opts.email}`,
      "test role",
      JSON.stringify(opts.permissions),
      opts.scopeToPic ? 1 : 0,
    )
    .run();
  const roleId = roleRes.meta.last_row_id as number;

  const userRes = await env.DB.prepare(
    `INSERT INTO users (email, name, role_id, status, manager_id, joined_at, can_create_projects)
     VALUES (?, ?, ?, 'active', ?, datetime('now'), ?)`
  )
    .bind(opts.email, opts.email.split("@")[0], roleId, opts.manager_id ?? null, opts.canCreateProjects ? 1 : 0)
    .run();
  const userId = userRes.meta.last_row_id as number;

  const token = `test-token-${userId}-${Math.random().toString(36).slice(2)}`;
  const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`
  )
    .bind(token, userId, expires)
    .run();

  return { userId, bearer: `Bearer ${token}` };
}

async function api(
  method: string,
  path: string,
  bearer: string,
  body?: any,
): Promise<{ status: number; json: any }> {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: bearer,
      "Content-Type": "application/json",
    },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await SELF.fetch(`https://test.local${path}`, init);
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

// ── Setup: clean state between tests ─────────────────────────────

beforeEach(async () => {
  // Wipe rows that any test might create. Order respects FKs.
  await env.DB.exec(`DELETE FROM project_activity`);
  await env.DB.exec(`DELETE FROM project_finance`);
  await env.DB.exec(`DELETE FROM sales_entries`);
  await env.DB.exec(`DELETE FROM projects`);
  await env.DB.exec(`DELETE FROM sessions`);
  // user_brands + users get wiped to keep seedUser() idempotent.
  await env.DB.exec(`DELETE FROM user_brands`);
  await env.DB.exec(`DELETE FROM users`);
  await env.DB.exec(`DELETE FROM roles WHERE is_system = 0`);

  // Seed a fresh admin per test so the created_by FK holds.
  const admin = await seedUser({
    email: "admin@test.local",
    permissions: ["*"],
    scopeToPic: false,
    canCreateProjects: true,
  });
  adminBearer = admin.bearer;
});

// ── The five smoke tests ─────────────────────────────────────────

describe("Projects module — smoke pack", () => {
  test("POST /api/projects creates row + finance + activity", async () => {
    const res = await api("POST", "/api/projects", adminBearer, {
      name: "Test project",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
      organizer: "TEST ORG",
    });
    expect(res.status).toBe(201);
    expect(res.json.id).toBeGreaterThan(0);
    expect(typeof res.json.code).toBe("string");

    const row = await env.DB.prepare(
      `SELECT id, name, brand, archived_at FROM projects WHERE id = ?`,
    )
      .bind(res.json.id)
      .first<{ id: number; name: string; brand: string; archived_at: string | null }>();
    expect(row).toBeTruthy();
    expect(row!.brand).toBe("AKEMI");
    expect(row!.archived_at).toBeNull();

    const finance = await env.DB.prepare(
      `SELECT project_id FROM project_finance WHERE project_id = ?`,
    )
      .bind(res.json.id)
      .first();
    expect(finance).toBeTruthy();

    const activity = await env.DB.prepare(
      `SELECT action FROM project_activity WHERE project_id = ?`,
    )
      .bind(res.json.id)
      .all<{ action: string }>();
    const actions = (activity.results ?? []).map((r) => r.action);
    expect(actions).toContain("created");
  });

  test("POST /api/projects saves the contractor and fair status picked on New Project", async () => {
    const confirmed = await api("POST", "/api/projects", adminBearer, {
      name: "Confirmed fair",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
      start_date: "2027-03-10",
      end_date: "2027-03-14",
      contractor: "DREAM ART (M) SDN BHD",
      status: "confirmed",
    });
    expect(confirmed.status).toBe(201);
    const row = await env.DB.prepare(
      `SELECT contractor, status, setup_start_at, dismantle_start_at FROM projects WHERE id = ?`,
    )
      .bind(confirmed.json.id)
      .first<{ contractor: string | null; status: string; setup_start_at: string | null; dismantle_start_at: string | null }>();
    expect(row).toEqual({
      contractor: "DREAM ART (M) SDN BHD",
      status: "confirmed",
      setup_start_at: "2027-03-09",
      dismantle_start_at: "2027-03-15",
    });

    const plain = await api("POST", "/api/projects", adminBearer, {
      name: "Plain fair",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
    });
    expect(plain.status).toBe(201);
    const plainRow = await env.DB.prepare(`SELECT contractor, status FROM projects WHERE id = ?`)
      .bind(plain.json.id)
      .first<{ contractor: string | null; status: string }>();
    expect(plainRow).toEqual({ contractor: null, status: "pending" });

    const bad = await api("POST", "/api/projects", adminBearer, {
      name: "Bad status",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
      status: "done",
    });
    expect(bad.status).toBe(400);
  });

  test("POST /api/projects/:id/archive soft-deletes and list filter respects archived_at", async () => {
    const created = await api("POST", "/api/projects", adminBearer, {
      name: "Archivable",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
    });
    expect(created.status).toBe(201);
    const id = created.json.id;

    const archived = await api("POST", `/api/projects/${id}/archive`, adminBearer);
    expect(archived.status).toBeLessThan(400);

    const row = await env.DB.prepare(
      `SELECT archived_at FROM projects WHERE id = ?`,
    )
      .bind(id)
      .first<{ archived_at: string | null }>();
    expect(row!.archived_at).not.toBeNull();

    // Default list excludes archived.
    const defaultList = await api("GET", "/api/projects?per_page=200", adminBearer);
    expect(defaultList.status).toBe(200);
    const ids = (defaultList.json?.data ?? []).map((p: any) => p.id);
    expect(ids).not.toContain(id);

    // Opt-in surfaces it.
    const withArchived = await api(
      "GET",
      "/api/projects?per_page=200&include_archived=1",
      adminBearer,
    );
    expect(withArchived.status).toBe(200);
    const allIds = (withArchived.json?.data ?? []).map((p: any) => p.id);
    expect(allIds).toContain(id);
  });

  test("GET /api/projects?organizer= filters by organizer, comma-separated multi-select", async () => {
    // Owner 2026-10-22 ("add on organizer"): the list narrows to the picked
    // organizer(s). A single value matches one; a comma-separated list matches
    // any of them. Mirrors the brand filter (p.organizer IN (...)).
    const alpha = await api("POST", "/api/projects", adminBearer, {
      name: "Alpha event", brand: "AKEMI", state: "SELANGOR", venue: "VENUE A", organizer: "ORG ALPHA",
    });
    const beta = await api("POST", "/api/projects", adminBearer, {
      name: "Beta event", brand: "AKEMI", state: "SELANGOR", venue: "VENUE B", organizer: "ORG BETA",
    });
    expect(alpha.status).toBe(201);
    expect(beta.status).toBe(201);

    const idsOf = (r: { json: any }) =>
      ((r.json?.data ?? []) as { id: number }[]).map((p) => p.id).sort((a, b) => a - b);
    const both = [alpha.json.id, beta.json.id].sort((a: number, b: number) => a - b);

    // Single organizer -> only its event.
    const onlyAlpha = await api(
      "GET",
      `/api/projects?per_page=200&organizer=${encodeURIComponent("ORG ALPHA")}`,
      adminBearer,
    );
    expect(onlyAlpha.status).toBe(200);
    expect(idsOf(onlyAlpha)).toEqual([alpha.json.id]);

    // Comma-separated list -> both events (the multi-select case).
    const listed = await api(
      "GET",
      `/api/projects?per_page=200&organizer=${encodeURIComponent("ORG ALPHA")},${encodeURIComponent("ORG BETA")}`,
      adminBearer,
    );
    expect(listed.status).toBe(200);
    expect(idsOf(listed)).toEqual(both);

    // No organizer param -> unfiltered.
    const all = await api("GET", "/api/projects?per_page=200", adminBearer);
    expect(all.status).toBe(200);
    expect(idsOf(all)).toEqual(both);
  });

  test("PIC assignment no longer requires the picked user's brand allow-list (ACL removed 2026-08-19)", async () => {
    const rep = await seedUser({
      email: "rep_a@test.local",
      permissions: ["projects.read", "projects.write"],
      scopeToPic: true,
      canCreateProjects: false,
    });

    // The rep has NO user_brands row for AKEMI. Before the PIC/brand ACL was
    // removed this returned 403; now the assignment succeeds — brand no longer
    // gates who can be a project's PIC.
    const ok = await api("POST", "/api/projects", adminBearer, {
      name: "Brand-gated no more",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
      pic_id: rep.userId,
    });
    expect(ok.status).toBe(201);
    const row = await env.DB.prepare(`SELECT pic_id FROM projects WHERE id = ?`)
      .bind(ok.json.id)
      .first<{ pic_id: number }>();
    expect(row!.pic_id).toBe(rep.userId);
  });

  test("a projects.write holder can now PATCH any project in their company (row ACL removed 2026-08-19)", async () => {
    const repA = await seedUser({
      email: "rep_a@test.local",
      permissions: ["projects.read", "projects.write"],
      scopeToPic: true,
      canCreateProjects: false,
    });
    const repB = await seedUser({
      email: "rep_b@test.local",
      permissions: ["projects.read", "projects.write"],
      scopeToPic: true,
      canCreateProjects: false,
    });

    const created = await api("POST", "/api/projects", adminBearer, {
      name: "rep B's project",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
      pic_id: repB.userId,
    });
    expect(created.status).toBe(201);
    const projectId = created.json.id;

    // rep A is NOT the PIC and has no brand rows, yet — with the row-level ACL
    // gone — a projects.write holder may edit any project in the same company.
    const ok = await api(
      "PATCH",
      `/api/projects/${projectId}`,
      repA.bearer,
      { name: "edited by a non-PIC rep" },
    );
    expect(ok.status).toBeLessThan(400);
    const row = await env.DB.prepare(`SELECT name FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ name: string }>();
    expect(row!.name).toBe("edited by a non-PIC rep");
  });

  test("Finance rollup — sales entry bumps project_finance.total_sales", async () => {
    const created = await api("POST", "/api/projects", adminBearer, {
      name: "Rollup target",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
    });
    expect(created.status).toBe(201);
    const projectId = created.json.id;

    const entry = await api("POST", "/api/sales/entries", adminBearer, {
      project_id: projectId,
      customer_name: "Test Customer",
      amount: 1500,
      occurred_at: new Date().toISOString().slice(0, 10),
    });
    expect(entry.status).toBe(201);

    const finance = await env.DB.prepare(
      `SELECT total_sales FROM project_finance WHERE project_id = ?`,
    )
      .bind(projectId)
      .first<{ total_sales: number | null }>();
    expect(finance?.total_sales ?? 0).toBe(1500);
  });

  test("Finance rollup — adding a rental line keeps a keyed-in lump-sum Total Sales", async () => {
    const created = await api("POST", "/api/projects", adminBearer, {
      name: "Lump-sum target",
      brand: "AKEMI",
      state: "SELANGOR",
      venue: "TEST VENUE",
    });
    expect(created.status).toBe(201);
    const projectId = created.json.id;
    const totalSales = async () =>
      (await env.DB.prepare(`SELECT total_sales FROM project_finance WHERE project_id = ?`)
        .bind(projectId)
        .first<{ total_sales: number | null }>())?.total_sales ?? 0;

    expect((await api("PATCH", `/api/projects/${projectId}/finance`, adminBearer, { total_sales: 23714 })).status).toBeLessThan(400);
    // Lines inserted directly: the D1 mirror's project_finance_lines has no
    // company_id, so the line route can't write here; the roll-up is the unit.
    const addLine = (kind: string, category: string, amount: number) =>
      env.DB.prepare(
        `INSERT INTO project_finance_lines (project_id, kind, category, description, amount, created_by)
         VALUES (?, ?, ?, ?, ?, 1)`,
      ).bind(projectId, kind, category, category, amount).run();

    await addLine("cost", "rental", 15900);
    await syncFinanceRollup(env, projectId);
    expect(await totalSales()).toBe(23714);

    // Once a real sales line exists the roll-up owns the figure again.
    await addLine("income", "sales", 500);
    await syncFinanceRollup(env, projectId);
    expect(await totalSales()).toBe(500);
  });
});
