import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";

const { close, list } = vi.hoisted(() => ({
  list: vi.fn(async (_db: unknown, _name: string, _offset: number): Promise<{ rows: unknown[]; more: boolean } | null> => ({ rows: [], more: false })),
  close: vi.fn(async (_db: unknown, _name: string, _through: string, _userId: number): Promise<number | null> => 2),
}));
vi.mock("../db/client", () => ({ getDb: () => ({}) }));
vi.mock("../services/healthMeasures", async (orig) => ({ ...(await orig<object>()), closeQueueFailures: close, readQueueFailures: list }));

import jobs from "./systemHealthJobs";

const post = (permissions: string[], path: string) => {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7, permissions: new Set(permissions) } as never);
    await next();
  });
  app.route("/", jobs);
  return app.request(path, { method: "POST" }, {} as Env);
};
const READ_AT = "2026-12-31T02:00:00.000Z";

describe("marking what was not delivered as dealt with", () => {
  beforeEach(() => close.mockClear());

  it("is refused to a reader of the page without the owner permission", async () => {
    expect((await post(["it.view"], `/queues/email_outbox/close?through=${READ_AT}`)).status).toBe(403);
    expect(close).not.toHaveBeenCalled();
  });

  it("closes up to the time the list was read, in the name of the person", async () => {
    const res = await post(["*"], `/queues/email_outbox/close?through=${READ_AT}`);
    expect(await res.json()).toEqual({ ok: true, closed: 2 });
    expect(close.mock.calls[0]!.slice(1)).toEqual(["email_outbox", READ_AT, 7]);
  });

  it("is refused without that time, with a time in the future, and for a list that has its own page", async () => {
    expect((await post(["*"], "/queues/email_outbox/close")).status).toBe(400);
    expect((await post(["*"], "/queues/email_outbox/close?through=2999-01-01T00:00:00Z")).status).toBe(400);
    close.mockResolvedValueOnce(null);
    expect((await post(["*"], `/queues/nope/close?through=${READ_AT}`)).status).toBe(404);
  });
});

describe("the list of what was not delivered", () => {
  const get = (path: string) => new Hono<{ Bindings: Env }>().route("/", jobs).request(path, {}, {} as Env);

  it("is read a page at a time, and refused for a wrong page or a queue without a list", async () => {
    expect(await (await get("/queues/email_outbox/failures?offset=100")).json()).toEqual({ ok: true, rows: [], more: false });
    expect(list.mock.calls[0]!.slice(1)).toEqual(["email_outbox", 100]);
    expect((await get("/queues/email_outbox/failures?offset=-1")).status).toBe(400);
    list.mockResolvedValueOnce(null);
    expect((await get("/queues/nope/failures")).status).toBe(404);
  });
});
