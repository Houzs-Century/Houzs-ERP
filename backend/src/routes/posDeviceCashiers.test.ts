import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";

const world = vi.hoisted(() => ({ cashiers: [] as Record<string, unknown>[] }));

vi.mock("../db/client", () => {
  const rows = (table: string) => (table === "pos_cashiers" ? world.cashiers.filter((c) => c.active) : []);
  const query = (table: string) => {
    const out = Promise.resolve(rows(table));
    return Object.assign(out, { limit: async () => (table === "pos_terminals" ? [{ id: 1, company_id: 1, project_id: 9, receipt_counter: 0, pending_count: 0, last_known_pending_count: 0 }] : rows(table)) });
  };
  const db = {
    select: () => ({ from: (t: Parameters<typeof getTableName>[0]) => ({ where: () => query(getTableName(t)) }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
    insert: () => ({ values: async () => undefined }),
    execute: async () => [{ id: 5, catalog_version: 3 }],
  };
  return { getDb: () => db };
});

import { posDevice } from "./pos-device";

const headers = { "X-POS-Device": "a".repeat(64), "content-type": "application/json" };
const cashier = (patch: Record<string, unknown> = {}) => ({ id: 1, code: "C01", name: "Booth One", role: "PARTTIME", pin_hash: "h1", max_discount_pct: "0", active: true, ...patch });
const beat = async () => (await posDevice.request("/heartbeat", { method: "POST", headers, body: "{}" }, {})).json() as Promise<{ cashiers_stamp: string; catalog_version: number }>;

describe("cashier changes reach a till without a catalogue push", () => {
  it("the heartbeat stamp changes with the PIN, the name, a new cashier and a switched off one", async () => {
    const seen: string[] = [];
    for (const list of [[cashier()], [cashier({ pin_hash: "h2" })], [cashier({ name: "Booth Two" })], [cashier(), cashier({ id: 2, code: "C02" })], [cashier({ active: false })]]) {
      world.cashiers = list;
      const r = await beat();
      expect(r.catalog_version).toBe(3);
      seen.push(r.cashiers_stamp);
    }
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("the till can fetch the list on its own, with the same stamp", async () => {
    world.cashiers = [cashier()];
    const res = await posDevice.request("/cashiers", { headers }, {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { cashiers: { pin_hash: string }[]; cashiers_stamp: string };
    expect(body.cashiers.map((c) => c.pin_hash)).toEqual(["h1"]);
    expect(body.cashiers_stamp).toBe((await beat()).cashiers_stamp);
  });
});
