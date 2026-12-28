import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import { patchProject } from "./projects";

describe("moving a project's start date", () => {
  it("adds the task offset to the date as an integer", async () => {
    const seen: string[] = [];
    const env = {
      DB: {
        prepare: (sql: string) => {
          seen.push(sql);
          const stmt = {
            bind: () => stmt,
            first: async () => ({ stage: "draft", start_date: "2027-03-01", end_date: null, pic_id: null }),
            run: async () => ({ meta: { changes: 1 } }),
          };
          return stmt;
        },
      },
    } as unknown as Env;
    await patchProject(env, 7, { start_date: "2027-03-10" }, 1);
    const redate = seen.find((s) => s.includes("UPDATE project_checklist"));
    expect(redate).toContain("?::date + due_offset_days::integer");
  });
});
