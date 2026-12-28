import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const told = vi.fn();
vi.mock("./personalNotice", () => ({ postPersonalNotice: (_e: unknown, o: unknown) => told(o) }));
vi.mock("./permissionHolders", () => ({ usersOnDeskFor: async () => ({ userIds: [1] }) }));
const { noteMailSent, SEND_ALARM } = await import("./mailSendAlarm");

const env = () => {
  const n = new Map<string, number>();
  return {
    DB: {
      prepare: () => {
        let a: unknown[] = [];
        const st = {
          bind: (...x: unknown[]) => ((a = x), st),
          first: async () => {
            const key = `${String(a[0])}|${String(a[1])}`;
            n.set(key, (n.get(key) ?? 0) + Number(a[2]));
            return { n: n.get(key) };
          },
          run: async () => ({ meta: {} }),
        };
        return st;
      },
    },
  } as unknown as Env;
};

beforeEach(() => told.mockReset());

describe("many emails by one person", () => {
  it("is said once a day, and only past the mark", async () => {
    const e = env();
    for (let i = 1; i < SEND_ALARM.hour; i++) await noteMailSent(e, { id: 9, name: "ZZ" }, 0);
    expect(told).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await noteMailSent(e, { id: 9, name: "ZZ" }, 0);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told.mock.calls[0]![0]).toMatchObject({ title: "Unusual number of emails sent: ZZ" });
  });

  it("never fails the send", async () => {
    const broken = { DB: { prepare: () => { throw new Error("down"); } } } as unknown as Env;
    await expect(noteMailSent(broken, { id: 9 })).resolves.toBeUndefined();
  });
});
