import { Hono } from "hono";
import type { Env } from "../types";
import { describe, expect, it } from "vitest";
import { approvalsRoutes } from "./mcpAdmin-approvals";

type Row = { id: string; user_id: number; kind: string; payload_json: string };

const ascii = (t: string): number[] => [...t].map((ch) => ch.charCodeAt(0));
const b64 = (bytes: number[]): string => btoa(String.fromCharCode(...bytes));
const chunk = (type: string, data: number[]): number[] => [(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...ascii(type), ...data, 0, 0, 0, 0];
const png = (tag: number): string => b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk("IDAT", [tag, 2, 3]), ...chunk("IEND", [])]);
const MINE = png(7);
const DECOY = png(99);
const HTML = b64(ascii("<!doctype html><script>alert(1)</script>"));

const payload = (fileName: string, mime: string, bytes: string): string => JSON.stringify({ path: "/api/x", upload: { fileName, mime, b64: bytes } });

/* The rows the SELECT must choose between differ only in the columns it filters on, and the ones it must NOT
   pick come FIRST, so a predicate dropped from the SQL hands back a decoy instead of nothing (owner 2026-12-24). */
const ROWS: Row[] = [
  { id: "mcp_1", user_id: 5, kind: "bulk", payload_json: payload("decoy-kind.png", "image/png", DECOY) },
  { id: "mcp_1", user_id: 9, kind: "route", payload_json: payload("decoy-user.png", "image/png", DECOY) },
  { id: "mcp_2", user_id: 5, kind: "route", payload_json: payload("decoy-id.png", "image/png", DECOY) },
  { id: "mcp_1", user_id: 5, kind: "route", payload_json: payload('ev"il/..\\name.png', "image/png", MINE) },
  { id: "mcp_page", user_id: 5, kind: "route", payload_json: payload("page.png", "image/png", HTML) },
  { id: "mcp_none", user_id: 5, kind: "route", payload_json: JSON.stringify({ path: "/api/x" }) },
];

function fakeDb(rows: Row[]): Env["DB"] {
  const db = {
    prepare: (sql: string) => {
      const cols = [...sql.matchAll(/([a-z_]+) = \?/g)].map((m) => m[1] as string);
      const lits = [...sql.matchAll(/([a-z_]+) = '([^']*)'/g)].map((m) => [m[1] as string, m[2] as string] as const);
      return {
        bind: (...args: unknown[]) => ({
          first: async <T,>(): Promise<T | null> => {
            const hit = rows.find(
              (r) =>
                cols.every((cnm, i) => String((r as unknown as Record<string, unknown>)[cnm]) === String(args[i])) &&
                lits.every(([cnm, v]) => String((r as unknown as Record<string, unknown>)[cnm]) === v),
            );
            return (hit ?? null) as T | null;
          },
        }),
      };
    },
  };
  return db as unknown as Env["DB"];
}

async function ask(path: string, who: { id: number; sessionOrigin?: string; impersonator?: number }): Promise<Response> {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = c.set as unknown as (k: string, v: unknown) => void;
    set("user", { id: who.id, impersonator: who.impersonator ?? null });
    if (who.sessionOrigin) set("sessionOrigin", who.sessionOrigin);
    c.env = { DB: fakeDb(ROWS) } as unknown as Env;
    await next();
  });
  app.route("/api/mcp-admin", approvalsRoutes as unknown as Hono);
  return await app.fetch(new Request(`https://zz.test/api/mcp-admin${path}`));
}

const FILE = "/me/approvals/mcp_1/file";

describe("the file on one waiting AI card", () => {
  it("is served to the person it belongs to, as what the bytes are and no further", async () => {
    const r = await ask(FILE, { id: 5 });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("content-disposition")).toBe('inline; filename="name.png"');
    expect(b64([...new Uint8Array(await r.arrayBuffer())])).toBe(MINE);
  });

  it("never reaches a colleague who has a card of the same number", async () => {
    const r = await ask(FILE, { id: 9 });
    expect(r.status).toBe(200);
    expect(b64([...new Uint8Array(await r.arrayBuffer())])).not.toBe(MINE);
  });

  it("is not there for a card that is not theirs or carries no file", async () => {
    expect((await ask("/me/approvals/mcp_other/file", { id: 5 })).status).toBe(404);
    expect((await ask("/me/approvals/mcp_none/file", { id: 5 })).status).toBe(404);
  });

  it("is not served through the AI Connector's own token, nor while viewing as someone else", async () => {
    expect((await ask(FILE, { id: 5, sessionOrigin: "mcp" })).status).toBe(403);
    expect((await ask(FILE, { id: 5, impersonator: 2 })).status).toBe(403);
  });

  it("will not serve a page that a card calls a picture", async () => {
    const r = await ask("/me/approvals/mcp_page/file", { id: 5 });
    expect(r.status).toBe(415);
    expect(r.headers.get("content-type")).toMatch(/json/);
  });
});
