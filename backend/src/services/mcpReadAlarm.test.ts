import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const told = vi.fn();
vi.mock("./personalNotice", () => ({ postPersonalNotice: (_e: unknown, o: unknown) => told(o) }));
vi.mock("./permissionHolders", () => ({ usersOnDeskFor: async () => ({ userIds: [1] }) }));
const { checkReadAlarm, READ_ALARM, sizeOf } = await import("./mcpReadAlarm");

const env = () => {
  const n = new Map<string, number>();
  return {
    DB: {
      prepare: (sql: string) => {
        let a: unknown[] = [];
        const st = {
          bind: (...x: unknown[]) => ((a = x), st),
          first: async () => {
            const key = `${String(a[0])}|${String(a[1])}`;
            n.set(key, (n.get(key) ?? 0) + Number(a[2]));
            return { n: n.get(key) };
          },
          run: async () => (expect(sql).toContain("DELETE"), { meta: {} }),
        };
        return st;
      },
    },
  } as unknown as Env;
};

beforeEach(() => told.mockReset());

describe("heavy reading by one person", () => {
  it("is said once a day to the people who manage the connector", async () => {
    const e = env();
    const big = { chars: READ_ALARM.hour.chars / 2, files: 0 };
    await checkReadAlarm(e, { id: 9, name: "ZZ" }, big, 0);
    expect(told).not.toHaveBeenCalled();
    await checkReadAlarm(e, { id: 9, name: "ZZ" }, big, 0);
    await checkReadAlarm(e, { id: 9, name: "ZZ" }, big, 0);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0]![0]).toMatchObject({ userIds: [1], title: "Unusually heavy AI reading: ZZ" });
  });

  it("counts files apart from text, and never fails the answer", async () => {
    expect(sizeOf([{ type: "text", text: "abc" }, { type: "resource" }])).toEqual({ chars: 3, files: 1 });
    const broken = { DB: { prepare: () => { throw new Error("down"); } } } as unknown as Env;
    await expect(checkReadAlarm(broken, { id: 9 }, { chars: 1, files: 0 })).resolves.toBeUndefined();
    expect(told).not.toHaveBeenCalled();
  });
});
