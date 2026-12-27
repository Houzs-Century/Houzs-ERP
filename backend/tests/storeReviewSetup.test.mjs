import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/setup-store-review-demo.mjs", import.meta.url));

const WORKFLOW = fileURLToPath(new URL("../../.github/workflows/run-script.yml", import.meta.url));

/* No database: the address points nowhere. */
const run = (extra) =>
  spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    timeout: 20_000,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
      STORE_REVIEW_EMAIL: "reviewer@example.com",
      ...extra,
    },
  });

describe("setup-store-review-demo", () => {
  it("stops unless the demo company code it is given is the one it creates", () => {
    for (const extra of [{}, { STORE_REVIEW_COMPANY_CODE: "" }, { STORE_REVIEW_COMPANY_CODE: "DEM0" }]) {
      const res = run(extra);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("STORE_REVIEW_COMPANY_CODE=DEMO");
    }
  });

  it("names neither the address nor the database when the connection fails", () => {
    const res = run({
      STORE_REVIEW_COMPANY_CODE: "DEMO",
      DATABASE_URL: "postgres://postgres.abcdefproject:pw@db-host.invalid:5432/postgres",
    });
    expect(res.status).toBe(1);
    const out = res.stdout + res.stderr;
    expect(out).toContain("FAILED");
    expect(out).toContain("<database>");
    for (const secret of ["db-host.invalid", "abcdefproject", "reviewer@example.com"]) {
      expect(out).not.toContain(secret);
    }
  });

  it("is the only script the shared runner hands the address secret to", () => {
    const line = readFileSync(WORKFLOW, "utf8")
      .split("\n")
      .filter((l) => l.includes("secrets.STORE_REVIEW_EMAIL"));
    expect(line).toHaveLength(1);
    expect(line[0].trim()).toBe(
      "STORE_REVIEW_EMAIL: ${{ inputs.script == 'setup-store-review-demo.mjs' && secrets.STORE_REVIEW_EMAIL || '' }}",
    );
  });
});
