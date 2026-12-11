// A store renamed in Project Maintenance > Venues takes its Showroom projects and
// showroom warehouses with it, in one transaction with the rename (owner
// 2026-12-10, 「要自动改」). What follows, and in which company, is unit-tested in
// src/scm/lib/venue-rename.test.ts; this guards that PATCH /api/projects/venues/:id
// still wires it.
//
// WHY A SOURCE-SHAPE TEST. The follow-ups update scm.warehouses, which exists in
// Postgres only, and the D1 test mirror of project_venues has no company_id, so a
// request-level test cannot run the handler. Asserting the handler's shape is the
// check that can fail here. The locator THROWS when the handler is gone.
import { describe, expect, test } from "vitest";

const src = (() => {
  const glob = import.meta.glob("../src/routes/projects.ts", {
    eager: true, query: "?raw", import: "default",
  }) as Record<string, string>;
  const paths = Object.keys(glob);
  if (paths.length !== 1) throw new Error(`expected routes/projects.ts, found ${paths.length}`);
  return glob[paths[0]].replace(/\r\n/g, "\n");
})();

function handler(anchor: string): string {
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error(`anchor not found in source: ${anchor}`);
  const end = src.indexOf("\napp.", at + anchor.length);
  return src.slice(at, end < 0 ? undefined : end);
}

describe("PATCH /venues/:id carries a rename to the store's followers", () => {
  const body = handler('app.patch("/venues/:id"');

  test("it reads the store in the active company before renaming", () => {
    expect(body).toMatch(/SELECT id, name, company_id AS companyid FROM project_venues WHERE id = \?\$\{activeCompanySql\(c\)\}/);
    expect(body).toContain("storeRename(");
  });

  test("the rename and its follow-ups run in one batch", () => {
    expect(body).toMatch(/c\.env\.DB\.batch\(\[update, \.\.\.followerStatements\(c\.env\.DB, rename\)\]\)/);
  });
});
