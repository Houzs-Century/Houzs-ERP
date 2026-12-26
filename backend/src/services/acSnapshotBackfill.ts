import type { Env, ACSalesOrder } from "../types";
import type { AutoCountClient } from "./autocount";

const STATE_KEY = "ac_snapshot_so_backfill";
const CONCURRENCY = 5;
const TIME_BUDGET_MS = 4 * 60_000;
const GIVE_UP_AFTER_NIGHTS = 7;

/** Order numbers looked up in one run. */
export const BACKFILL_PER_RUN = 500;

interface BackfillState {
  next: number;
  retry: number[];
  stalls: number;
  done: boolean;
}

const docNo = (n: number) => `SO-${String(n).padStart(6, "0")}`;

async function highestKnownNumber(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT max(doc_no) AS doc_no FROM (
       SELECT doc_no FROM ac_snapshot_sales_orders WHERE doc_no LIKE 'SO-______'
       UNION ALL
       SELECT doc_no FROM sales_orders WHERE doc_no LIKE 'SO-______'
     ) known`
  ).first<{ doc_no: string | null }>();
  return Number(row?.doc_no?.slice(3)) || 0;
}

async function loadState(env: Env): Promise<BackfillState | null> {
  const row = await env.DB.prepare(`SELECT value FROM system_settings WHERE key = ?`)
    .bind(STATE_KEY)
    .first<{ value: string | null }>();
  if (row?.value) return JSON.parse(row.value) as BackfillState;
  const top = await highestKnownNumber(env);
  return top > 0 ? { next: top, retry: [], stalls: 0, done: false } : null;
}

async function saveState(env: Env, state: BackfillState): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO system_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
    .bind(STATE_KEY, JSON.stringify(state))
    .run();
}

/**
 * Fills the Sales Order snapshot with orders the incremental read never sees.
 * The bridge has no date window or paging, so this walks the SO number series
 * downwards and asks /SalesOrder/getSingle for each number not yet stored.
 * A number whose lookup throws is kept and asked again after the walk.
 * Returns the sentence for the run message.
 */
export async function runSOBackfill(
  env: Env,
  client: Pick<AutoCountClient, "getSingle">,
  store: (orders: ACSalesOrder[]) => Promise<Set<string>>
): Promise<string> {
  const state = await loadState(env);
  if (!state) return "backfill: no order numbers known yet";
  const unreadable = () => (state.retry.length ? `, ${state.retry.length} unreadable` : "");
  if (state.done) return `backfill complete${unreadable()}`;

  const rows = await env.DB.prepare(`SELECT doc_no FROM ac_snapshot_sales_orders`).all<{ doc_no: string }>();
  const have = new Set(rows.results.map((r) => r.doc_no));

  const walking = state.next > 0;
  const wanted: number[] = [];
  let below = state.next;
  if (walking) {
    for (; below > 0 && wanted.length < BACKFILL_PER_RUN; below--) {
      if (!have.has(docNo(below))) wanted.push(below);
    }
  } else {
    state.retry = state.retry.filter((n) => !have.has(docNo(n)));
    wanted.push(...state.retry.slice(0, BACKFILL_PER_RUN));
  }

  const found: ACSalesOrder[] = [];
  const failed = new Set<number>();
  let asked = 0;
  let absent = 0;
  const deadline = Date.now() + TIME_BUDGET_MS;
  while (asked < wanted.length && Date.now() < deadline) {
    const chunk = wanted.slice(asked, asked + CONCURRENCY);
    const answers = await Promise.allSettled(chunk.map(async (n) => client.getSingle(docNo(n))));
    answers.forEach((a, i) => {
      if (a.status === "rejected") failed.add(chunk[i]);
      else if (a.value?.DocNo) found.push(a.value);
      else absent++;
    });
    asked += chunk.length;
  }

  const unstored = await store(found);
  for (const d of unstored) failed.add(Number(d.slice(3)));
  const stored = found.length - unstored.size;
  const span = asked ? `${docNo(wanted[0])}..${docNo(wanted[asked - 1])}` : "nothing to ask";

  if (asked > 0 && failed.size === asked) {
    if (!walking) {
      state.stalls++;
      state.done = state.stalls >= GIVE_UP_AFTER_NIGHTS;
      await saveState(env, state);
    }
    return `backfill ${span}: all ${asked} lookups failed, will ask again`;
  }

  if (walking) {
    state.next = asked < wanted.length ? wanted[asked] : below;
    state.retry.push(...failed);
  } else {
    const answered = new Set(wanted.slice(0, asked).filter((n) => !failed.has(n)));
    state.retry = state.retry.filter((n) => !answered.has(n));
    state.stalls = 0;
  }
  state.done = state.next === 0 && state.retry.length === 0;
  await saveState(env, state);

  const after = state.done ? "complete" : state.next > 0 ? `next ${docNo(state.next)}` : "retrying failures";
  return `backfill ${span}: ${stored} stored, ${absent} not in AutoCount, ${state.retry.length} to retry, ${after}`;
}
