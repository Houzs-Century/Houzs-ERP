import type { Env } from "../types";
import { connectorUser, type InnerCaller } from "../routes/mcp";
import { postPersonalNotice } from "./personalNotice";
import { asPerson, cronOrigin, type ReadIn } from "./mcp-proactive-run";
import { ALERT_TYPES, ALERTS_CONFIG, alertText, enabledSet, freshForPerson, mytDay, overflowText, roomToday, routeAlerts, type AlertItem } from "./mcp-alerts";
import {
  alertSwitches,
  allOptOuts,
  claimPerson,
  companyGrants,
  allCompanies,
  companyIdOf,
  dbRead,
  dollarParams,
  doneToday,
  finishPerson,
  inCompany,
  loadAlertItems,
  optOutsFor,
  recordSent,
  sentLedger,
  type SqlRead,
} from "./mcp-alerts-store";
import type { SlotDeps, SlotOut } from "./mcp-tool-slots";

/** The source tag of the bell notices (keeps them out of the office composer list and the pop-up banner). */
export const ALERT_NOTICE_SOURCE = "ai_alert";

export type OwnerAlertsSummary = { ran: boolean; reason?: string; day: string; items: number; people: number; done: number; sent: number; deferred: number; duplicates: number; hidden: number; noAccess: number; left: number; problems: string[] };

/**
 * One person's items, checked AS them: the document's company must be one they work in, and the document must read
 * as them through the connector (their permissions, company and scope). Stops after maxChecksPerPerson reads.
 */
export async function visibleFor(userId: number, fresh: readonly AlertItem[], room: number, grants: ReadonlyMap<number, ReadonlySet<number>>, read: ReadIn): Promise<{ send: AlertItem[]; deferred: number; hidden: number }> {
  const send: AlertItem[] = [];
  let deferred = 0;
  let hidden = 0;
  let checks = 0;
  for (const item of fresh) {
    if (checks >= ALERTS_CONFIG.maxChecksPerPerson) break;
    if (!inCompany(grants, userId, item.companyId)) {
      hidden += 1;
      continue;
    }
    checks += 1;
    const r = await read(item.api, undefined, String(item.companyId));
    if (!r.ok) {
      hidden += 1;
      continue;
    }
    if (send.length < room) send.push(item);
    else deferred += 1;
  }
  return { send, deferred, hidden };
}

const OWNER_ALERTS_JOB = "mcp-owner-alerts";

/** Runs the sending under its own job name, so System Health times it against other sends. */
export type RecordRun = (send: () => Promise<void>) => Promise<void>;

/**
 * The daily run (from runFromHourMyt, on the 30-minute alert cron). Each person is claimed for the day before their
 * turn, so an overlapping or later run never alerts them twice; people left when the time budget runs out are done
 * by the next run the same day. dryRun writes nothing and sends nothing.
 */
export async function runOwnerAlerts(env: Env, execCtx: unknown, nowMs: number, opts: { dryRun: boolean; anyHour: boolean; record: RecordRun }): Promise<OwnerAlertsSummary> {
  const { day, hour } = mytDay(nowMs);
  const q = dbRead(env.DB);
  const out: OwnerAlertsSummary = { ran: false, day, items: 0, people: 0, done: 0, sent: 0, deferred: 0, duplicates: 0, hidden: 0, noAccess: 0, left: 0, problems: [] };
  // PR #7189: a run with nothing to send is still recorded, once, or System Health reads the job as missed.
  const recordIdle = async (since: string) => {
    const ran = await q("SELECT 1 AS ran FROM job_runs WHERE job = ? AND started_at >= ? LIMIT 1", [OWNER_ALERTS_JOB, since]);
    if (!ran.length) await opts.record(async () => {});
  };
  // From the run hour, not midnight: a first run recorded at 03:00 must not stand in for the 08:00 one.
  const runHour = hour < ALERTS_CONFIG.runFromHourMyt ? 0 : ALERTS_CONFIG.runFromHourMyt;
  const dueSince = new Date(Date.parse(`${day}T00:00:00+08:00`) + runHour * 3_600_000).toISOString();
  if (!opts.anyHour && hour < ALERTS_CONFIG.runFromHourMyt) {
    await recordIdle(new Date(0).toISOString());
    return { ...out, reason: "before the run hour" };
  }
  const enabled = enabledSet(await alertSwitches(q));
  if (!enabled.size) {
    await recordIdle(dueSince);
    return { ...out, reason: "no alert type is switched on" };
  }
  const done = opts.dryRun ? new Set<number>() : await doneToday(q, day);
  const { items, problems } = await loadAlertItems(q, enabled, day, nowMs, { forUser: null, companyId: null });
  const byPerson = routeAlerts(items, enabled, await allOptOuts(q));
  const people = [...byPerson.keys()].filter((u) => !done.has(u)).sort((a, b) => a - b);
  Object.assign(out, { ran: true, items: items.length, people: byPerson.size, problems });
  if (!people.length) {
    await recordIdle(dueSince);
    return out;
  }
  await opts.record(() => sendToPeople(env, execCtx, people, byPerson, day, opts.dryRun, out, problems));
  out.left = people.length - out.done;
  return out;
}

async function sendToPeople(env: Env, execCtx: unknown, people: number[], byPerson: ReadonlyMap<number, AlertItem[]>, day: string, dryRun: boolean, out: OwnerAlertsSummary, problems: string[]): Promise<void> {
  const q = dbRead(env.DB);
  const ledger = await sentLedger(q, people, day);
  const grants = await companyGrants(q, people);
  const k: InnerCaller = { env, ctx: execCtx, origin: cronOrigin(env) };
  const started = Date.now();
  for (const userId of people) {
    if (Date.now() - started > ALERTS_CONFIG.runBudgetMs) break;
    if (!dryRun && !(await claimPerson(env.DB, day, userId))) continue;
    out.done += 1;
    const { fresh, duplicate } = freshForPerson(userId, byPerson.get(userId) ?? [], ledger.last);
    out.duplicates += duplicate;
    try {
      const room = roomToday(ledger.today.get(userId) ?? 0);
      const nothing = { ok: true as const, value: { send: [], deferred: 0, hidden: 0 } };
      const allowed = !fresh.length || (await connectorUser(env, userId)) !== null;
      const got = !allowed ? { ok: false as const } : fresh.length ? await asPerson(k, userId, (_ctx, _user, readIn) => visibleFor(userId, fresh, room, grants, readIn)) : nothing;
      if (!got.ok) {
        out.noAccess += 1;
        if (!dryRun) await finishPerson(env.DB, day, userId, { sent: 0, deferred: 0, hidden: fresh.length, note: "no connector access" });
        continue;
      }
      const v = got.value;
      out.hidden += v.hidden;
      out.deferred += v.deferred;
      if (dryRun) {
        out.sent += v.send.length;
        continue;
      }
      for (const item of v.send) {
        const t = alertText(item, k.origin);
        await postPersonalNotice(env, { userIds: [userId], category: t.category, title: t.title, body: t.body, source: ALERT_NOTICE_SOURCE, expiresDays: 7 });
        await recordSent(env.DB, userId, item, day);
      }
      if (v.deferred > 0) {
        const o = overflowText(v.deferred);
        await postPersonalNotice(env, { userIds: [userId], category: "GENERAL", title: o.title, body: o.body, source: ALERT_NOTICE_SOURCE, expiresDays: 2 });
      }
      out.sent += v.send.length;
      await finishPerson(env.DB, day, userId, { sent: v.send.length, deferred: v.deferred, hidden: v.hidden, note: "" });
    } catch (e) {
      problems.push(`person ${userId}: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
    }
  }
}

const json = (v: unknown, isError = false, note = ""): SlotOut => ({ text: JSON.stringify(v), isError, status: isError ? 503 : 200, note, target: "my_alerts" });

/** The read-only SQL hook of a proactive slot tool (W2), when the connector offers it. */
export type SqlReadDeps = { sqlRead?: (text: string, params: unknown[]) => Promise<Record<string, unknown>[]> };

/** The my_alerts tool: what this person is responsible for right now, in one company, each document read as them. Read-only. */
export async function myAlertsAnswer(deps: SlotDeps & SqlReadDeps): Promise<SlotOut> {
  const raw = deps.sqlRead;
  if (typeof raw !== "function") return json({ error: "my_alerts is not available yet on this server." }, true, "no sqlRead");
  return myAlertsWith((text, params) => raw(dollarParams(text), params), deps);
}

/** my_alerts over a read-only query function (tests pass a fake). */
export async function myAlertsWith(q: SqlRead, deps: Pick<SlotDeps, "user" | "company" | "origin" | "today" | "now" | "read">): Promise<SlotOut> {
  const sw = await alertSwitches(q);
  const enabled = enabledSet(sw);
  const switchedOffForCompany = ALERT_TYPES.filter((t) => !sw[t.key]).map((t) => t.name);
  if (!enabled.size) return json({ alerts: [], switchedOffForCompany, note: "Alerts are switched off for the company (the AI Connector admin turns them on in System > AI Connector > Alerts)." });
  const me = deps.user.id;
  const grants = await companyGrants(q, [me]);
  let companies: { id: number; code: string }[];
  if (deps.company) {
    const id = await companyIdOf(q, deps.company);
    if (!id) return json({ error: `Unknown company ${deps.company}.` }, true, "unknown company");
    companies = [{ id, code: deps.company }];
  } else companies = await allCompanies(q);
  const mineCompanies = companies.filter((co) => inCompany(grants, me, co.id));
  if (!mineCompanies.length) return json({ alerts: [], note: deps.company ? `You do not work in ${deps.company}.` : "You do not work in any company." });
  const off = await optOutsFor(q, me);
  const ledger = await sentLedger(q, [me], deps.today);
  const shown: (AlertItem & { companyCode: string })[] = [];
  const perCompany: { company: string; found: number; shown: number }[] = [];
  const problems: string[] = [];
  let checked = 0;
  let notChecked = 0;
  for (const co of mineCompanies) {
    const got = await loadAlertItems(q, enabled, deps.today, deps.now, { forUser: me, companyId: co.id });
    problems.push(...got.problems);
    const mine = got.items.filter((i) => i.to.includes(me) && i.companyId === co.id).sort((a, b) => b.days - a.days || a.ref.localeCompare(b.ref));
    let here = 0;
    for (const i of mine) {
      if (checked >= ALERTS_CONFIG.myAlertsMax) {
        notChecked += 1;
        continue;
      }
      checked += 1;
      const r = await deps.read(i.api);
      if (r.ok) {
        shown.push({ ...i, companyCode: co.code });
        here += 1;
      }
    }
    perCompany.push({ company: co.code, found: mine.length, shown: here });
  }
  const byType: Record<string, number> = {};
  for (const a of shown) byType[a.type] = (byType[a.type] ?? 0) + 1;
  const hiddenElsewhere = !deps.company && perCompany.some((p) => p.found > p.shown);
  return json({
    today: deps.today,
    companies: perCompany,
    count: shown.length,
    byType,
    alerts: shown.map((a) => ({ type: a.type, company: a.companyCode, title: alertText(a, deps.origin).title, party: a.party, detail: a.detail, url: `${deps.origin}${a.page}`, notified: ledger.last.has(`${me}|${a.type}|${a.id}`), ...(off.has(a.type) ? { youTurnedThisTypeOff: true } : {}) })),
    ...(notChecked ? { notChecked } : {}),
    switchedOffForCompany,
    ...(off.size ? { youTurnedOff: ALERT_TYPES.filter((t) => off.has(t.key)).map((t) => t.name), howToTurnOn: "System > AI Connector > Alerts > My alerts" } : {}),
    ...(problems.length ? { couldNotRead: problems.map((p) => p.split(":")[0]) } : {}),
    ...(hiddenElsewhere ? { tip: "Some documents did not open in your current company. Ask again with company set to that company to see them." } : {}),
    note: "Only documents this person is responsible for and can open with their own login, in each company they work in. No money is shown here.",
  });
}
