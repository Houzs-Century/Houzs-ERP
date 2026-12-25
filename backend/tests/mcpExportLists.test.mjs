import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EXPORT_LISTS } from "../src/services/mcp-round3";

describe("export_excel lists", () => {
  it("every list's address is a page the ERP really serves", () => {
    const matrix = fs.readFileSync(fileURLToPath(new URL("../../docs/generated/route-capability-matrix.csv", import.meta.url)), "utf8").split("\n");
    const served = (p) => matrix.some((l) => l.startsWith(`GET,${p},`));
    for (const [k, v] of Object.entries(EXPORT_LISTS)) expect(served(v.path) || (/^\/api\/scm\/outstanding\/(so|si)$/.test(v.path) && matrix.some((l) => l.startsWith("GET,/api/scm/outstanding/"))), `${k} ${v.path}`).toBe(true);
  });
});
