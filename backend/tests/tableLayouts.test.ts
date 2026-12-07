import { SELF, env } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import { __resetCompanyContextCacheForTest } from "../src/middleware/companyContext";

/* ────────────────────────────────────────────────────────────────────────────
   TABLE LAYOUTS (routes/tableLayouts.ts, mig 0236 / D1 142).

   Column layouts moved off localStorage so that (1) an admin can set a
   COMPANY-WIDE default view without a deploy, and (2) a user's own arrangement
   follows their account to another machine. The properties worth pinning:

     • a user's row and the company default are DIFFERENT rows — writing one
       never touches the other, which is what makes changing a default safe;
     • the company is the SERVER's resolved active company. There is no company
       field in any body, so a caller cannot write into a company they aren't
       in — and the same table_key in two companies stays two rows;
     • only settings.manage may write a default (everyone may write their own);
     • whatever a browser sends is normalised before storage, because the input
       is one machine's accumulated prefs and a corrupt width must not cost the
       user the rest of the layout.
   ──────────────────────────────────────────────────────────────────────────── */

const TABLE = "sales-orders-v2";

interface Actor {
  id: number;
  bearer: string;
}

async function seedActor(permissions: string[]): Promise<Actor> {
  const suffix = Math.random().toString(36).slice(2);
  const role = await env.DB.prepare(
    `INSERT INTO roles (name, description, permissions, scope_to_pic)
     VALUES (?, 'test', ?, 0)`,
  )
    .bind(`tl_${suffix}`, JSON.stringify(permissions))
    .run();
  const user = await env.DB.prepare(
    `INSERT INTO users (email, name, role_id, status, joined_at)
     VALUES (?, 'Layout Tester', ?, 'active', datetime('now'))`,
  )
    .bind(`tl_${suffix}@test.local`, role.meta.last_row_id)
    .run();
  const id = Number(user.meta.last_row_id);
  const token = `tl-${suffix}`;
  await env.DB.prepare(
    `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`,
  )
    .bind(token, id, new Date(Date.now() + 3_600_000).toISOString())
    .run();
  await env.DB.prepare(
    `INSERT INTO user_companies (user_id, company_id) VALUES (?, 1), (?, 2)`,
  )
    .bind(id, id)
    .run();
  return { id, bearer: `Bearer ${token}` };
}

function req(
  actor: Actor,
  path: string,
  init: { method?: string; body?: unknown; companyId?: number } = {},
) {
  return SELF.fetch(`https://test.local/api/table-layouts${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: actor.bearer,
      "Content-Type": "application/json",
      "X-Company-Id": String(init.companyId ?? 2),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const layout = (over: Record<string, unknown> = {}) => ({
  order: ["so_date", "debtor_name", "status"],
  hidden: ["reference"],
  shown: ["stock_status"],
  widths: { so_date: 120 },
  pinned: [],
  ...over,
});

beforeEach(async () => {
  // The companies master lives only in Postgres (multi-company arrived after
  // the D1 cutover), so the mirror has to stand it up — same as
  // idempotencyCompanyScope.test.ts.
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS companies (
       id INTEGER PRIMARY KEY,
       code TEXT NOT NULL,
       name TEXT NOT NULL,
       is_active INTEGER NOT NULL DEFAULT 1
     )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS user_companies (
       user_id INTEGER NOT NULL,
       company_id INTEGER NOT NULL,
       PRIMARY KEY (user_id, company_id)
     )`,
  ).run();
  await env.DB.exec(`DELETE FROM table_layouts`);
  await env.DB.exec(`DELETE FROM user_companies`);
  await env.DB.exec(`DELETE FROM companies`);
  await env.DB.exec(`DELETE FROM sessions`);
  await env.DB.exec(`DELETE FROM users`);
  await env.DB.exec(`DELETE FROM roles WHERE is_system = 0`);
  await env.DB.prepare(
    `INSERT INTO companies (id, code, name, is_active) VALUES
       (1, 'HOUZS', 'Houzs Century', 1),
       (2, '2990', '2990 Home', 1)`,
  ).run();
  __resetCompanyContextCacheForTest();
});

describe("table layouts", () => {
  test("a saved layout comes back as MINE, and a second save updates one row", async () => {
    const user = await seedActor(["sales_orders.read"]);

    expect((await req(user, `/${TABLE}`, { method: "PUT", body: { layout: layout() } })).status).toBe(200);
    let body = await (await req(user, "")).json<{ mine: Record<string, { layout: { order: string[] } }> }>();
    expect(body.mine[TABLE]?.layout.order).toEqual(["so_date", "debtor_name", "status"]);

    await req(user, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["status"] }) } });
    body = await (await req(user, "")).json<{ mine: Record<string, { layout: { order: string[] } }> }>();
    expect(body.mine[TABLE]?.layout.order).toEqual(["status"]);

    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM table_layouts WHERE user_id = ?`,
    )
      .bind(user.id)
      .first<{ n: number }>();
    expect(Number(rows?.n)).toBe(1);
  });

  test("the company default is a separate row, and only settings.manage may write it", async () => {
    const plain = await seedActor(["sales_orders.read"]);
    const admin = await seedActor(["settings.manage"]);

    // A user's own layout, then an admin default on the SAME table.
    await req(plain, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["mine"] }) } });
    expect(
      (await req(plain, `/${TABLE}/default`, { method: "PUT", body: { layout: layout() } })).status,
    ).toBe(403);
    expect(
      (await req(admin, `/${TABLE}/default`, {
        method: "PUT",
        body: { layout: layout({ order: ["company"] }) },
      })).status,
    ).toBe(200);

    // The admin write reached the default row only — the user still has theirs.
    const body = await (await req(plain, "")).json<{
      defaults: Record<string, Record<string, { order: string[] }>>;
      mine: Record<string, { layout: { order: string[] } }>;
      canManageDefaults: boolean;
    }>();
    expect(body.defaults["2"]?.[TABLE]?.order).toEqual(["company"]);
    expect(body.mine[TABLE]?.layout.order).toEqual(["mine"]);
    expect(body.canManageDefaults).toBe(false);

    const adminView = await (await req(admin, "")).json<{ canManageDefaults: boolean }>();
    expect(adminView.canManageDefaults).toBe(true);
  });

  test("the active company owns the row — the same table in two companies is two layouts", async () => {
    const admin = await seedActor(["settings.manage"]);

    await req(admin, `/${TABLE}/default`, {
      method: "PUT",
      companyId: 2,
      body: { layout: layout({ order: ["for_2990"] }) },
    });
    await req(admin, `/${TABLE}/default`, {
      method: "PUT",
      companyId: 1,
      body: { layout: layout({ order: ["for_houzs"] }) },
    });

    // Both defaults are offered whichever company the caller is in — that is
    // what lets the Columns panel present the other company's layout as a
    // one-click preset.
    const body = await (await req(admin, "", { companyId: 2 })).json<{
      defaults: Record<string, Record<string, { order: string[] }>>;
    }>();
    expect(body.defaults["2"]?.[TABLE]?.order).toEqual(["for_2990"]);
    expect(body.defaults["1"]?.[TABLE]?.order).toEqual(["for_houzs"]);
  });

  test("MINE is scoped to the active company, so a switch never shows the other company's layout", async () => {
    const user = await seedActor(["sales_orders.read"]);
    await req(user, `/${TABLE}`, { method: "PUT", companyId: 2, body: { layout: layout({ order: ["a"] }) } });

    const inHouzs = await (await req(user, "", { companyId: 1 })).json<{ mine: Record<string, unknown> }>();
    expect(inHouzs.mine[TABLE]).toBeUndefined();
  });

  /* ── Cross-company SHARED boards (owner 2026-08-19) ────────────────────────
     The Delivery/TMS queue boards render ONE queue for every company, so their
     live arrangement must not fork per company: saves pin to the caller's
     lowest visible company, GET serves the newest row from ANY company, and a
     save collapses the rows the old scoping left behind. */
  const SHARED = "dg:dg-delivery-planning";

  /* The boards moved onto DataTable (2026-09-26), which keeps the old storageKey
     as its table id WITHOUT the "dg:" prefix: that key must stay shared too, or
     the board forks per company the day it moves. */
  test.each([SHARED, "dg-delivery-planning-v2"])(
    "a shared board's layout follows the user across company windows, pinned to one row (%s)",
    async (key) => {
      const user = await seedActor(["sales_orders.read"]);

      // Saved from a 2990 window …
      expect(
        (await req(user, `/${key}`, { method: "PUT", companyId: 2, body: { layout: layout({ order: ["board"] }) } }))
          .status,
      ).toBe(200);

      // … and read back identically from a HOUZS window.
      const inHouzs = await (await req(user, "", { companyId: 1 })).json<{
        mine: Record<string, { layout: { order: string[] } }>;
      }>();
      expect(inHouzs.mine[key]?.layout.order).toEqual(["board"]);

      // The row is pinned to the lowest visible company, not the window's.
      const row = await env.DB.prepare(
        `SELECT company_id FROM table_layouts WHERE table_key = ? AND user_id = ?`,
      )
        .bind(key, user.id)
        .first<{ company_id: number }>();
      expect(Number(row?.company_id)).toBe(1);
    },
  );

  test("a shared board serves the NEWEST forked row, and the next save collapses the fork", async () => {
    const user = await seedActor(["sales_orders.read"]);

    // The fork the old per-company scoping left behind: an old Houzs row and a
    // newer 2990 row for the same shared key.
    await env.DB.prepare(
      `INSERT INTO table_layouts (company_id, user_id, table_key, layout, updated_at, updated_by) VALUES
         (1, ?, ?, ?, '2026-08-01T00:00:00Z', ?),
         (2, ?, ?, ?, '2026-08-18T00:00:00Z', ?)`,
    )
      .bind(
        user.id, SHARED, JSON.stringify(layout({ order: ["old_houzs"] })), user.id,
        user.id, SHARED, JSON.stringify(layout({ order: ["new_2990"] })), user.id,
      )
      .run();

    // Whichever window asks, the newest arrangement answers.
    for (const companyId of [1, 2]) {
      const body = await (await req(user, "", { companyId })).json<{
        mine: Record<string, { layout: { order: string[] } }>;
      }>();
      expect(body.mine[SHARED]?.layout.order).toEqual(["new_2990"]);
    }

    // One save later the fork is gone: a single row, on the pinned company.
    await req(user, `/${SHARED}`, { method: "PUT", companyId: 2, body: { layout: layout({ order: ["merged"] }) } });
    const rows = await env.DB.prepare(
      `SELECT company_id FROM table_layouts WHERE table_key = ? AND user_id = ?`,
    )
      .bind(SHARED, user.id)
      .all<{ company_id: number }>();
    expect((rows.results ?? []).map((r) => Number(r.company_id))).toEqual([1]);
  });

  test("a browser's junk is normalised rather than stored or echoed", async () => {
    const user = await seedActor(["sales_orders.read"]);
    await req(user, `/${TABLE}`, {
      method: "PUT",
      body: {
        layout: {
          order: ["ok", 7, null, "ok", "x".repeat(200)],
          hidden: "not-an-array",
          widths: { ok: "wide", tall: -50, fine: 300.4 },
          pinned: ["ok"],
          note: "<script>alert(1)</script>",
        },
      },
    });

    const body = await (await req(user, "")).json<{
      mine: Record<string, { layout: Record<string, unknown> }>;
    }>();
    const stored = body.mine[TABLE]!.layout;
    // Non-strings, duplicates and over-long keys drop; a bad list becomes empty;
    // widths clamp to a usable pixel range; unknown fields never survive.
    expect(stored.order).toEqual(["ok"]);
    expect(stored.hidden).toEqual([]);
    expect(stored.widths).toEqual({ tall: 40, fine: 300 });
    expect(stored).not.toHaveProperty("note");
  });

  test("deleting my layout leaves the company default standing", async () => {
    const admin = await seedActor(["settings.manage"]);
    await req(admin, `/${TABLE}/default`, { method: "PUT", body: { layout: layout({ order: ["company"] }) } });
    await req(admin, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["mine"] }) } });

    expect((await req(admin, `/${TABLE}`, { method: "DELETE" })).status).toBe(200);

    const body = await (await req(admin, "")).json<{
      defaults: Record<string, Record<string, { order: string[] }>>;
      mine: Record<string, unknown>;
    }>();
    expect(body.mine[TABLE]).toBeUndefined();
    expect(body.defaults["2"]?.[TABLE]?.order).toEqual(["company"]);
  });

  test("a DataGrid table key round-trips, group-by and all", async () => {
    // The 30 pages still on the vendored SCM DataGrid namespace their rows
    // 'dg:<storageKey>', and those storage keys carry dots. Both shapes used to
    // be rejected by the key check, which would have left those lists out.
    const admin = await seedActor(["settings.manage"]);
    const key = "dg:cn-g.cn-from-order-lines.layout.v1";

    const res = await req(admin, `/${key}/default`, {
      method: "PUT",
      body: { layout: layout({ groupBy: ["supplier"], pinned: ["doc_no"] }) },
    });
    expect(res.status).toBe(200);

    const body = await (await req(admin, "")).json<{
      defaults: Record<string, Record<string, { groupBy: string[]; pinned: string[] }>>;
    }>();
    expect(body.defaults["2"]?.[key]?.groupBy).toEqual(["supplier"]);
    expect(body.defaults["2"]?.[key]?.pinned).toEqual(["doc_no"]);
  });

  test("an unknown table key is refused before anything is written", async () => {
    const user = await seedActor(["sales_orders.read"]);
    const res = await req(user, "/../../etc/passwd", { method: "PUT", body: { layout: layout() } });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const rows = await env.DB.prepare(`SELECT COUNT(*) AS n FROM table_layouts`).first<{ n: number }>();
    expect(Number(rows?.n)).toBe(0);
  });
});

/* ────────────────────────────────────────────────────────────────────────────
   NAMED layouts (mig 0239). A saved column set the user can switch back to —
   data, not a pointer, which is why none of this touches the live-arrangement
   sync above. What matters: the live row and the saved ones share a table and
   must never write through each other, names are the user's own namespace, and
   another account's layout is invisible rather than merely read-only.
   ──────────────────────────────────────────────────────────────────────────── */
describe("named layouts", () => {
  /* Layout management is the "*" wildcard — Owner / Super Admin — by owner
     decision 2026-08-02 (权限只有 super admin 或者 owner 看得见). Everyone else
     still switches layouts and arranges their own columns; they just cannot
     create, rename or delete a named one. */
  const seedManager = () => seedActor(["*"]);

  const listMine = async (actor: Actor) =>
    (await (await req(actor, `/${TABLE}/layouts`)).json<{
      layouts: Array<{ id: number; name: string; layout: { order: string[] } }>;
    }>()).layouts;

  test("saving a layout leaves the live arrangement alone, and vice versa", async () => {
    const user = await seedManager();

    await req(user, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["live"] }) } });
    const created = await req(user, `/${TABLE}/layouts`, {
      method: "POST",
      body: { name: "Finance review", layout: layout({ order: ["saved"] }) },
    });
    expect(created.status).toBe(200);

    // Two rows, two jobs.
    expect((await listMine(user))[0]?.layout.order).toEqual(["saved"]);
    let body = await (await req(user, "")).json<{
      mine: Record<string, { layout: { order: string[] } }>;
      myLayouts: Record<string, Array<{ name: string }>>;
    }>();
    expect(body.mine[TABLE]?.layout.order).toEqual(["live"]);
    expect(body.myLayouts[TABLE]?.map((l) => l.name)).toEqual(["Finance review"]);

    // Editing the live arrangement must not write through to the saved one…
    await req(user, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["moved"] }) } });
    expect((await listMine(user))[0]?.layout.order).toEqual(["saved"]);

    // …and a reset must not take the saved layouts with it.
    expect((await req(user, `/${TABLE}`, { method: "DELETE" })).status).toBe(200);
    body = await (await req(user, "")).json<{
      mine: Record<string, unknown>;
      myLayouts: Record<string, Array<{ name: string }>>;
    }>();
    expect(body.mine[TABLE]).toBeUndefined();
    expect(body.myLayouts[TABLE]?.map((l) => l.name)).toEqual(["Finance review"]);
  });

  test("names are the user's own namespace, case-insensitively", async () => {
    const user = await seedManager();
    const other = await seedManager();

    await req(user, `/${TABLE}/layouts`, { method: "POST", body: { name: "Ops", layout: layout() } });
    const dupe = await req(user, `/${TABLE}/layouts`, {
      method: "POST",
      body: { name: "  ops  ", layout: layout() },
    });
    expect(dupe.status).toBe(409);

    // The same name under a different account is not a clash.
    expect(
      (await req(other, `/${TABLE}/layouts`, { method: "POST", body: { name: "Ops", layout: layout() } })).status,
    ).toBe(200);
    expect((await listMine(other)).map((l) => l.name)).toEqual(["Ops"]);
  });

  test("rename and delete answer 404 for somebody else's layout", async () => {
    const owner = await seedManager();
    // Also a manager — so what is being tested is OWNERSHIP, not the gate.
    const stranger = await seedManager();
    await req(owner, `/${TABLE}/layouts`, { method: "POST", body: { name: "Mine", layout: layout() } });
    const id = (await listMine(owner))[0]!.id;

    // Not 403: an id that isn't yours should not be confirmed to exist.
    expect(
      (await req(stranger, `/${TABLE}/layouts/${id}`, { method: "PATCH", body: { name: "Theirs" } })).status,
    ).toBe(404);
    expect((await req(stranger, `/${TABLE}/layouts/${id}`, { method: "DELETE" })).status).toBe(404);
    expect((await listMine(owner))[0]?.name).toBe("Mine");

    expect(
      (await req(owner, `/${TABLE}/layouts/${id}`, { method: "PATCH", body: { name: "Renamed" } })).status,
    ).toBe(200);
    expect((await listMine(owner))[0]?.name).toBe("Renamed");
    expect((await req(owner, `/${TABLE}/layouts/${id}`, { method: "DELETE" })).status).toBe(200);
    expect(await listMine(owner)).toEqual([]);
  });

  test("a blank or unusable name is refused, not stored", async () => {
    const user = await seedManager();
    for (const name of ["", "   ", 42, null]) {
      const res = await req(user, `/${TABLE}/layouts`, { method: "POST", body: { name, layout: layout() } });
      expect(res.status).toBe(400);
    }
    expect(await listMine(user)).toEqual([]);
  });

  test("only Owner / Super Admin may manage layouts", async () => {
    const staff = await seedActor(["sales_orders.read", "settings.manage"]);
    const manager = await seedManager();

    // settings.manage is enough to publish a company DEFAULT (that gate is
    // older and unchanged); it is not enough to manage named layouts.
    expect(
      (await req(staff, `/${TABLE}/layouts`, { method: "POST", body: { name: "Nope", layout: layout() } })).status,
    ).toBe(403);

    await req(manager, `/${TABLE}/layouts`, { method: "POST", body: { name: "Ops", layout: layout() } });
    const id = (await listMine(manager))[0]!.id;
    expect(
      (await req(staff, `/${TABLE}/layouts/${id}`, { method: "PATCH", body: { name: "Nope" } })).status,
    ).toBe(403);
    expect((await req(staff, `/${TABLE}/layouts/${id}`, { method: "DELETE" })).status).toBe(403);

    // …and they can still read the picker and their own live arrangement.
    const body = await (await req(staff, "")).json<{ canManageLayouts: boolean }>();
    expect(body.canManageLayouts).toBe(false);
    expect(
      (await req(staff, `/${TABLE}`, { method: "PUT", body: { layout: layout() } })).status,
    ).toBe(200);
  });

  test("an admin can name the company default, and clear the name again", async () => {
    const manager = await seedManager();
    const staff = await seedActor(["sales_orders.read"]);

    // Nothing to name until a default exists.
    expect((await req(manager, `/${TABLE}/default`, { method: "PATCH", body: { name: "X" } })).status).toBe(404);

    await req(manager, `/${TABLE}/default`, { method: "PUT", body: { layout: layout() } });
    expect(
      (await req(manager, `/${TABLE}/default`, { method: "PATCH", body: { name: "  Production view  " } })).status,
    ).toBe(200);

    // Everyone sees the name — it is what the whole company inherits.
    let body = await (await req(staff, "")).json<{
      defaultNames: Record<string, Record<string, string>>;
    }>();
    expect(body.defaultNames["2"]?.[TABLE]).toBe("Production view");

    expect((await req(staff, `/${TABLE}/default`, { method: "PATCH", body: { name: "Mine" } })).status).toBe(403);

    // Clearing it falls back to being named after the company.
    await req(manager, `/${TABLE}/default`, { method: "PATCH", body: { name: "   " } });
    body = await (await req(staff, "")).json<{ defaultNames: Record<string, Record<string, string>> }>();
    expect(body.defaultNames["2"]?.[TABLE]).toBeUndefined();
  });

  test("a saved layout can be edited in place, and the live row never is", async () => {
    const manager = await seedManager();
    await req(manager, `/${TABLE}/layouts`, { method: "POST", body: { name: "Ops", layout: layout() } });
    const id = (await listMine(manager))[0]!.id;
    await req(manager, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["live"] }) } });

    expect(
      (await req(manager, `/${TABLE}/layouts/${id}`, {
        method: "PUT",
        body: { layout: layout({ order: ["edited"] }) },
      })).status,
    ).toBe(200);

    expect((await listMine(manager))[0]?.layout.order).toEqual(["edited"]);
    // Editing a saved layout is not editing what is on screen.
    const body = await (await req(manager, "")).json<{ mine: Record<string, { layout: { order: string[] } }> }>();
    expect(body.mine[TABLE]?.layout.order).toEqual(["live"]);

    // And the live row's id is not addressable through this route either.
    const live = await env.DB.prepare(
      `SELECT id FROM table_layouts WHERE user_id = ? AND name IS NULL`,
    )
      .bind(manager.id)
      .first<{ id: number }>();
    expect(
      (await req(manager, `/${TABLE}/layouts/${Number(live?.id)}`, {
        method: "PUT",
        body: { layout: layout({ order: ["hijack"] }) },
      })).status,
    ).toBe(404);
  });

  test("the live row cannot be deleted through the layouts route", async () => {
    const user = await seedManager();
    await req(user, `/${TABLE}`, { method: "PUT", body: { layout: layout({ order: ["live"] }) } });
    const live = await env.DB.prepare(
      `SELECT id FROM table_layouts WHERE user_id = ? AND name IS NULL`,
    )
      .bind(user.id)
      .first<{ id: number }>();

    // Handing the live row's id to the named-layout route must miss entirely.
    expect((await req(user, `/${TABLE}/layouts/${Number(live?.id)}`, { method: "DELETE" })).status).toBe(404);
    const body = await (await req(user, "")).json<{ mine: Record<string, unknown> }>();
    expect(body.mine[TABLE]).toBeTruthy();
  });
});

/* ── Company-SHARED layouts (mig 20260925) ────────────────────────────────────
   A team-wide named view (user_id NULL, is_shared 1): a layout MANAGER edits it,
   everyone in the company reads it. Distinct from the single company default —
   the two must not clobber each other. */
describe("company-shared layouts", () => {
  const seedManager = () => seedActor(["*"]);
  const SEED = "dg:dg-delivery-planning-v2";

  test("a manager's shared layout is seen by everyone; a non-manager cannot write one", async () => {
    const manager = await seedManager();
    const plain = await seedActor(["sales_orders.read"]);

    expect(
      (await req(plain, `/${SEED}/shared`, {
        method: "PUT",
        body: { name: "delivery-date", layout: layout({ order: ["p"] }) },
      })).status,
    ).toBe(403);
    expect(
      (await req(manager, `/${SEED}/shared`, {
        method: "PUT",
        body: { name: "delivery-date", layout: layout({ order: ["team"] }) },
      })).status,
    ).toBe(200);

    // Everyone in the company reads it, not just the manager who wrote it.
    const body = await (await req(plain, "")).json<{
      sharedLayouts: Record<string, Array<{ name: string; layout: { order: string[] } }>>;
    }>();
    expect((body.sharedLayouts[SEED] ?? []).find((l) => l.name === "delivery-date")?.layout.order).toEqual(["team"]);
  });

  test("a shared layout and the company default are different rows — neither clobbers the other", async () => {
    const manager = await seedManager();
    await req(manager, `/${SEED}/default`, { method: "PUT", body: { layout: layout({ order: ["default"] }) } });
    await req(manager, `/${SEED}/shared`, { method: "PUT", body: { name: "em-order", layout: layout({ order: ["shared"] }) } });

    let body = await (await req(manager, "")).json<{
      defaults: Record<string, Record<string, { order: string[] }>>;
      sharedLayouts: Record<string, Array<{ name: string; layout: { order: string[] } }>>;
    }>();
    expect(body.defaults["2"]?.[SEED]?.order).toEqual(["default"]);
    expect((body.sharedLayouts[SEED] ?? []).find((l) => l.name === "em-order")?.layout.order).toEqual(["shared"]);

    // Resetting the shared one leaves the default standing.
    expect((await req(manager, `/${SEED}/shared/em-order`, { method: "DELETE" })).status).toBe(200);
    body = await (await req(manager, "")).json<{
      defaults: Record<string, Record<string, { order: string[] }>>;
      sharedLayouts: Record<string, Array<{ name: string }>>;
    }>();
    expect(body.defaults["2"]?.[SEED]?.order).toEqual(["default"]);
    expect(body.sharedLayouts[SEED] ?? []).toHaveLength(0);
  });

  test("editing a shared layout updates the one row, never a second", async () => {
    const manager = await seedManager();
    await req(manager, `/${SEED}/shared`, { method: "PUT", body: { name: "sg-order", layout: layout({ order: ["v1"] }) } });
    await req(manager, `/${SEED}/shared`, { method: "PUT", body: { name: "sg-order", layout: layout({ order: ["v2"] }) } });

    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM table_layouts WHERE table_key = ? AND user_id IS NULL AND is_shared = 1`,
    )
      .bind(SEED)
      .first<{ n: number }>();
    expect(Number(rows?.n)).toBe(1);
    const body = await (await req(manager, "")).json<{
      sharedLayouts: Record<string, Array<{ name: string; layout: { order: string[] } }>>;
    }>();
    expect((body.sharedLayouts[SEED] ?? []).find((l) => l.name === "sg-order")?.layout.order).toEqual(["v2"]);
  });

  test("a cross-company board's shared layout is ONE copy for both companies", async () => {
    const manager = await seedManager();
    const viewer = await seedActor(["sales_orders.read"]);

    // Written with a 2990 window active …
    expect(
      (await req(manager, `/${SEED}/shared`, {
        method: "PUT",
        companyId: 2,
        body: { name: "delivery-date", layout: layout({ order: ["one_for_all"] }) },
      })).status,
    ).toBe(200);

    // … and seen, identically, by a viewer on the HOUZS window.
    const inHouzs = await (await req(viewer, "", { companyId: 1 })).json<{
      sharedLayouts: Record<string, Array<{ name: string; layout: { order: string[] } }>>;
    }>();
    expect((inHouzs.sharedLayouts[SEED] ?? []).find((l) => l.name === "delivery-date")?.layout.order).toEqual(["one_for_all"]);

    // Stored as a single row across the group, not one per company.
    const rows = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM table_layouts WHERE table_key = ? AND user_id IS NULL AND is_shared = 1`,
    )
      .bind(SEED)
      .first<{ n: number }>();
    expect(Number(rows?.n)).toBe(1);

    // A reset clears it for both.
    expect((await req(manager, `/${SEED}/shared/delivery-date`, { method: "DELETE", companyId: 1 })).status).toBe(200);
    const after = await (await req(viewer, "", { companyId: 2 })).json<{ sharedLayouts: Record<string, unknown[]> }>();
    expect(after.sharedLayouts[SEED] ?? []).toHaveLength(0);
  });
});

describe("saved views", () => {
  interface ViewsBody {
    myLayouts: Record<string, Array<{ id: number; name: string; filters: unknown }>>;
    mine: Record<string, { layout: { order: string[] } }>;
    activeViews: Record<string, string>;
  }
  const filters = {
    page: { state: "PENDING_DELIVERY", region: "KL_SEL" },
    sort: { key: "so_date", dir: "desc" },
    funnels: { branding: ["ZANOTTI"] },
    search: "wong",
  };

  test("any staff member saves their own view, filters and all, in the active company only", async () => {
    const staff = await seedActor(["sales_orders.read"]);
    const res = await req(staff, `/${TABLE}/views`, {
      method: "POST",
      body: { name: "KL this week", layout: layout(), filters },
    });
    expect(res.status).toBe(200);

    const here = await (await req(staff, "")).json<ViewsBody>();
    expect(here.myLayouts[TABLE]?.map((v) => [v.name, v.filters])).toEqual([["KL this week", filters]]);
    const other = await (await req(staff, "", { companyId: 1 })).json<ViewsBody>();
    expect(other.myLayouts[TABLE]).toBeUndefined();
  });

  test("a layout saved before views existed reads as a view with no filters", async () => {
    const staff = await seedActor(["sales_orders.read"]);
    await env.DB.prepare(
      `INSERT INTO table_layouts (company_id, user_id, name, table_key, layout) VALUES (2, ?, 'Old', ?, ?)`,
    )
      .bind(staff.id, TABLE, JSON.stringify(layout()))
      .run();
    const body = await (await req(staff, "")).json<ViewsBody>();
    expect(body.myLayouts[TABLE]?.[0]?.filters).toBeNull();
  });

  test("update, rename and delete touch only the caller's own view", async () => {
    const owner = await seedActor(["sales_orders.read"]);
    const other = await seedActor(["sales_orders.read"]);
    const created = await (
      await req(owner, `/${TABLE}/views`, { method: "POST", body: { name: "Mine", layout: layout(), filters } })
    ).json<{ view: { id: number } }>();
    const id = created.view.id;

    expect((await req(other, `/${TABLE}/views/${id}`, { method: "PUT", body: { layout: layout(), filters: {} } })).status).toBe(404);
    expect((await req(other, `/${TABLE}/views/${id}`, { method: "PATCH", body: { name: "Hijack" } })).status).toBe(404);
    expect((await req(other, `/${TABLE}/views/${id}`, { method: "DELETE" })).status).toBe(404);
    expect((await req(owner, `/${TABLE}/views/${id}`, { method: "DELETE", companyId: 1 })).status).toBe(404);

    expect(
      (await req(owner, `/${TABLE}/views/${id}`, { method: "PUT", body: { layout: layout(), filters: { search: "tan" } } })).status,
    ).toBe(200);
    expect((await req(owner, `/${TABLE}/views/${id}`, { method: "PATCH", body: { name: "Renamed" } })).status).toBe(200);
    const body = await (await req(owner, "")).json<ViewsBody>();
    expect(body.myLayouts[TABLE]?.[0]).toMatchObject({
      name: "Renamed",
      filters: { page: {}, sort: null, funnels: {}, search: "tan" },
    });
    expect((await req(owner, `/${TABLE}/views/${id}`, { method: "DELETE" })).status).toBe(200);
  });

  test("a second view with the same name is refused, case-insensitively", async () => {
    const staff = await seedActor(["sales_orders.read"]);
    await req(staff, `/${TABLE}/views`, { method: "POST", body: { name: "Overdue", layout: layout(), filters } });
    const dup = await req(staff, `/${TABLE}/views`, { method: "POST", body: { name: "overdue", layout: layout(), filters } });
    expect(dup.status).toBe(409);
  });

  test("junk filters are normalised before storage", async () => {
    const staff = await seedActor(["sales_orders.read"]);
    await req(staff, `/${TABLE}/views`, {
      method: "POST",
      body: {
        name: "Junk",
        layout: layout(),
        filters: { page: { state: 7, region: "KL" }, sort: { key: "x", dir: "sideways" }, funnels: { a: "nope", b: [1, "ok"] }, search: 9 },
      },
    });
    const body = await (await req(staff, "")).json<ViewsBody>();
    expect(body.myLayouts[TABLE]?.[0]?.filters).toEqual({
      page: { region: "KL" },
      sort: null,
      funnels: { b: ["ok"] },
      search: "",
    });
  });

  test("the last-used view is remembered per company and never blanks the live columns", async () => {
    const staff = await seedActor(["sales_orders.read"]);
    await req(staff, `/${TABLE}`, { method: "PUT", body: { layout: layout() } });
    expect((await req(staff, `/${TABLE}/active-view`, { method: "PUT", body: { ref: "saved:12", layout: layout({ order: [] }) } })).status).toBe(200);
    await req(staff, `/${TABLE}/active-view`, { method: "PUT", body: { ref: "saved:99" }, companyId: 1 });

    const here = await (await req(staff, "")).json<ViewsBody>();
    expect(here.activeViews[TABLE]).toBe("saved:12");
    expect(here.mine[TABLE]?.layout.order).toEqual(["so_date", "debtor_name", "status"]);
    const other = await (await req(staff, "", { companyId: 1 })).json<ViewsBody>();
    expect(other.activeViews[TABLE]).toBe("saved:99");

    await req(staff, `/${TABLE}/active-view`, { method: "PUT", body: { ref: null } });
    const cleared = await (await req(staff, "")).json<ViewsBody>();
    expect(cleared.activeViews[TABLE]).toBeUndefined();
  });
});
