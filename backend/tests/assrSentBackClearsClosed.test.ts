import { env } from "cloudflare:test";
import { beforeEach, describe, expect, test } from "vitest";
import { transitionStage } from "../src/services/assr";

/* ASSR/2611-057 (owner 2026-12-07): staff moved a case to Completed and three
   seconds later back to Pending Delivery / Service. The move back kept closed_at,
   so Delivery Planning showed its delivery leg Delivered instead of Pending
   Schedule, and the HC Delivery sheet and the leg write guard treated it as closed. */

const USER_ID = 73;

beforeEach(async () => {
  await env.DB.exec(`DELETE FROM assr_activity`);
  await env.DB.exec(`DELETE FROM assr_stage_history`);
  await env.DB.exec(`DELETE FROM assr_cases`);
  await env.DB.prepare(`INSERT OR IGNORE INTO roles (id, name) VALUES (1, 'sent-back-test-role')`).run();
  await env.DB.prepare(`INSERT OR IGNORE INTO users (id, email, role_id, status) VALUES (?, ?, 1, 'active')`)
    .bind(USER_ID, `sent-back-${USER_ID}@example.com`)
    .run();
  await env.DB.prepare(`INSERT INTO assr_cases (id, assr_no, doc_no, stage) VALUES (1, 'ASSR/BACK-1', 'SO-BACK-1', 'pending_solution')`).run();
});

async function stamps(): Promise<{ closed_at: string | null; completion_date: string | null; stage: string }> {
  return (await env.DB.prepare(`SELECT closed_at, completion_date, stage FROM assr_cases WHERE id = 1`).first())!;
}

describe("a case sent back from Completed is open again", () => {
  test("Completed then Pending Delivery / Service clears closed_at and completion_date", async () => {
    await transitionStage(env, 1, "completed" as never, USER_ID);
    expect((await stamps()).closed_at).not.toBeNull();
    await transitionStage(env, 1, "pending_delivery_service" as never, USER_ID);
    expect(await stamps()).toEqual({ closed_at: null, completion_date: null, stage: "pending_delivery_service" });
  });
});
