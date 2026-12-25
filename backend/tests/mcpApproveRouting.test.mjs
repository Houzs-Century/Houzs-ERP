import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const routes = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "routes");
const src = (f) => fs.readFileSync(path.join(routes, f), "utf8");

describe("every Approve path runs an undo row as an undo (review of #6628, 2026-12-17)", () => {
  it("only routes/mcp.ts calls runApprovedAction or runApprovedUndo; every other route file goes through runApprovedRow", () => {
    const callers = fs
      .readdirSync(routes)
      .filter((f) => f.endsWith(".ts") && !f.includes(".test.") && f !== "mcp.ts")
      .filter((f) => /runApprovedAction|runApprovedUndo/.test(src(f)));
    expect(callers).toEqual([]);
    expect(src("mcpAdmin.ts")).toMatch(/runApprovedRow\(/);
    expect(src("mcpAdmin-approvals.ts")).toMatch(/runApprovedRow\(/);
  });
});
