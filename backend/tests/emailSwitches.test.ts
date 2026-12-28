// The Settings, Email rows, the switches the server accepts and the switch each
// mail purpose reads are one set; a purpose outside it is never sent.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../src/types";

vi.mock("../src/middleware/auth", () => ({ requirePermission: () => async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock("../src/services/audit", () => ({ audit: async () => {} }));

const { EMAIL_CHANNELS, EMAIL_SETTING_ROWS, isChannelEnabled } = await import("../src/services/email");
const settingsRoutes = (await import("../src/routes/settings")).default;

function env(stored: Record<string, boolean> = {}) {
  const written: string[] = [];
  const DB = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind: (...a: unknown[]) => ((args = a), stmt),
        first: async () => (String(args[0]) in stored ? { value: JSON.stringify({ value: stored[String(args[0])] }) } : null),
        all: async () => ({ results: [] }),
        run: async () => (sql.includes("app_settings") && written.push(String(args[0])), {}),
      };
      return stmt;
    },
  };
  return { env: { DB } as unknown as Env, written };
}

describe("email switches", () => {
  it("shows a row for every purpose with a switch, and accepts exactly those rows", async () => {
    const { env: e, written } = env();
    const app = new Hono<{ Bindings: Env }>().route("/", settingsRoutes);
    const shown = (await (await app.request("/email", {}, e)).json()) as { channels: { key: string }[] };
    const keys = shown.channels.map((r) => r.key);
    expect(keys).toEqual(["email.enabled", ...EMAIL_CHANNELS.map((c) => `email.${c.purpose}`)]);
    const body = Object.fromEntries([...keys, "email.assr_daily_digest", "email.invoice"].map((k) => [k, false]));
    await app.request("/email", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, e);
    expect(written).toEqual(keys);
  });

  it("each switch holds its own purpose", async () => {
    for (const row of EMAIL_SETTING_ROWS.slice(1)) {
      const purpose = row.key.slice("email.".length) as (typeof EMAIL_CHANNELS)[number]["purpose"];
      expect(await isChannelEnabled(env({ [row.key]: false }).env, purpose)).toBe(false);
      expect(await isChannelEnabled(env({ [row.key]: true }).env, purpose)).toBe(true);
      expect(await isChannelEnabled(env().env, purpose)).toBe(row.defaultOn);
    }
  });

  it("every switch has code that sends its mail", () => {
    const root = new URL("../src/", import.meta.url).pathname;
    const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "services/email.ts");
    const code = sources.map((f) => readFileSync(root + f, "utf8")).join("\n");
    expect(EMAIL_CHANNELS.map((c) => c.purpose).filter((p) => !new RegExp(`purpose: ["']${p}["']`).test(code))).toEqual([]);
  });

  it("a purpose that no longer exists is switched off, even when its old setting says on", async () => {
    for (const gone of ["assr_survey", "supplier_invite", "assr_sla_escalation", "ai_brief", "ai_alert", "client_error_digest", "project_due_reminder", "invoice"]) {
      expect(await isChannelEnabled(env({ [`email.${gone}`]: true }).env, gone as never)).toBe(false);
    }
    expect(await isChannelEnabled(env().env, "generic")).toBe(true);
  });
});
