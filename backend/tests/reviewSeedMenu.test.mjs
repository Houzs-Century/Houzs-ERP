import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { cleanDump, endsTransaction, extensionsUsed, reviewTarget } from "../scripts/lib/review-copy-dump.mjs";
import { SCREENS } from "../scripts/review-copy/screens.mjs";
import { MENU_CHECKS, addDays, mytToday, phoneMenuPaths } from "../scripts/review-copy/seed.mjs";
import { FIXED_SWITCHES } from "../scripts/review-copy/switches.mjs";
import { FIXED } from "../src/review/env";

// The store review copy's seed against the phone menu, and the pure half of its build.
const app = readFileSync(new URL("../../frontend/src/mobile/MobileApp.tsx", import.meta.url), "utf8");
const unseeded = (source) => phoneMenuPaths(source).filter((path) => !Object.hasOwn(MENU_CHECKS, path));

describe("every phone menu row has seeded data in the review copy", () => {
  test("each row is covered by backend/scripts/review-copy/seed.mjs", () => {
    expect(phoneMenuPaths(app).length).toBeGreaterThan(50);
    expect(unseeded(app)).toEqual([]);
  });

  test("a new row without seeded data is caught", () => {
    const added = app.replace("export const MOBILE_MENU_GROUPS", "export const MOBILE_MENU_GROUPS_BEFORE")
      .concat('\nexport const MOBILE_MENU_GROUPS = [\n  { to: "/scm/brand-new-screen" },\n];\n');
    expect(unseeded(added)).toContain("/scm/brand-new-screen");
  });

  test("no entry is left for a row the menu dropped", () => {
    const paths = new Set(phoneMenuPaths(app));
    expect(Object.keys(MENU_CHECKS).filter((path) => !paths.has(path))).toEqual([]);
  });

  test("a row either counts something or says why it cannot", () => {
    for (const [path, checks] of Object.entries(MENU_CHECKS)) {
      if (Array.isArray(checks)) expect(checks.length, path).toBeGreaterThan(0);
      else expect(checks.outside, path).toBeTruthy();
    }
  });

  test("each row the copy's database or a stand-in serves has its screen's calls in the rehearsal", () => {
    const counted = Object.keys(MENU_CHECKS).filter((path) => Array.isArray(MENU_CHECKS[path]) || MENU_CHECKS[path].standIn);
    expect(Object.keys(SCREENS).sort()).toEqual(counted.sort());
  });

  test("the rehearsal runs the app with the switches the review Worker fixes", () => {
    expect(FIXED_SWITCHES).toEqual(FIXED);
  });

  test("days are Malaysian", () => {
    expect(mytToday(new Date("2026-01-01T16:30:00Z"))).toBe("2026-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("which database the build may load", () => {
  const ref = (c) => c.repeat(20);
  const at = (login, project) => `postgres://${login}.${project}:pw@aws-0-x.pooler.supabase.com:5432/postgres`;
  const production = at("postgres", ref("p"));
  const denied = [ref("p"), ref("s")];

  test("accepts another project, as review_app", () => {
    expect(reviewTarget(at("review_app", ref("r")), production, denied).ref).toBe(ref("r"));
  });

  test.each([
    ["production", at("review_app", ref("p")), denied],
    ["staging", at("review_app", ref("s")), denied],
    ["the dumped project, even off the deny list", at("review_app", ref("p")), []],
    ["another login", at("postgres", ref("r")), denied],
    ["an address of no project", "postgres://review_app:pw@db.example.invalid:5432/postgres", denied],
    ["connection options", `${at("review_app", ref("r"))}?options=x`, denied],
  ])("refuses %s", (_what, dsn, list) => {
    expect(() => reviewTarget(dsn, production, list)).toThrow();
  });
});

describe("fitting the dump to the copy", () => {
  const members = [{ extension: "pg_trgm", name: "gin_trgm_ops" }, { extension: "pg_trgm", name: "similarity" }];
  const dump = [
    "\\restrict abc",
    "SET transaction_timeout = 0;",
    "CREATE SCHEMA scm;",
    "CREATE INDEX i ON scm.t USING gin (name public.gin_trgm_ops);",
    "CREATE FUNCTION scm.f() RETURNS real",
    "    LANGUAGE sql",
    "    SET search_path TO 'scm', 'public'",
    "    AS $$ SELECT public.similarity('a', 'b') $$;",
    "CREATE TABLE public.similarity_log (id integer);",
    "\\unrestrict abc",
  ].join("\n");

  test("drops what the server cannot take and points extension objects at their schema", () => {
    const out = cleanDump(dump, members);
    expect(out).not.toMatch(/restrict|transaction_timeout|CREATE SCHEMA/);
    expect(out).toContain("extensions.gin_trgm_ops");
    expect(out).toContain("extensions.similarity('a', 'b')");
    expect(out).toContain("SET search_path TO 'scm', 'public', 'extensions'");
    expect(out).toContain("public.similarity_log");
    expect(extensionsUsed(dump, members)).toEqual(["pg_trgm"]);
  });

  test("notices a statement that would end the build's transaction", () => {
    expect(endsTransaction("SELECT 1;\nCOMMIT;")).toBe(true);
    expect(endsTransaction("DO $x$ BEGIN\n  NULL;\nEND;\n$x$;")).toBe(false);
  });
});
