import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(new URL(`../src/routes/${p}`, import.meta.url), "utf8");

describe("the alarms are told about the work", () => {
  it("every AI connector answer is weighed", () => {
    expect(src("mcp.ts")).toContain("checkReadAlarm(c.env, id.user, sizeOf(");
  });

  it("compose and reply are both counted", () => {
    expect(src("mail-center.ts").match(/await noteMailSent\(c\.env, c\.get\("user"\)\);/g)).toHaveLength(2);
  });
});
