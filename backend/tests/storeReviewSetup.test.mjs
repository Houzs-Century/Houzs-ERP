import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../scripts/setup-store-review-demo.mjs", import.meta.url));

/* Only the refusals before any connection: the address points nowhere. */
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
});
