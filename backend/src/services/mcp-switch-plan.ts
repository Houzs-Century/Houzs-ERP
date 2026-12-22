import type { Env } from "../types";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { tierFor } from "./mcp-route-writes";
import { ACTION_SWITCH_KEYS, ACTIONS_KEY, actionSwitches, moduleSwitches, moduleSwitchKey } from "./mcp-store";

type Db = Env["DB"];

/** One row's setting: off, normal changes, or normal plus high-risk changes (High implies Normal). */
export type Level = "off" | "normal" | "high";
/** Read-only (all off), Everyday (all normal), Full access (high where a row has high-risk changes). */
export type Preset = "read" | "everyday" | "full";
/** One row as the page sends it. */
export type SwitchSet = { module: string; normal: boolean; high: boolean };
/** One row as the page shows it. */
export type PlanRow = { module: string; label: string; group: string; normal: number; high: number; hasHigh: boolean; level: Level; help: string };
/** The whole AI permissions list: rows in page order, the preset they match, and the main switch. */
export type Plan = { rows: PlanRow[]; preset: Preset | "custom"; main: boolean };
/** One switch that a save actually changed. */
export type SwitchChange = { key: string; label: string; from: boolean; to: boolean };

/** The older named actions, folded into the list as rows of their own (each is one switch, normal only). */
export const PSEUDO_ROWS: Record<string, { label: string; group: string; help: string; key: string }> = {
  "@mail-reply": { label: "Mail Center replies", group: "Email & meetings", help: "Reply in an existing Mail Center thread from the person's own mailbox.", key: ACTION_SWITCH_KEYS.mail_reply },
  "@notes": { label: "Service-case notes", group: "Service", help: "Add a note to a service case.", key: ACTION_SWITCH_KEYS.note },
};

/** Page groups, in order. A module not listed lands in "Other". */
export const MODULE_GROUPS: [string, string[]][] = [
  ["Sales", ["sales-orders", "consignment", "pos", "projects"]],
  ["Delivery & service", ["delivery", "fleet", "service-cases", "@notes"]],
  ["Purchasing & stock", ["purchasing", "inventory", "products"]],
  ["Finance", ["accounting"]],
  ["People & HR", ["hr"]],
  ["Email & meetings", ["communication", "@mail-reply"]],
  ["Admin", ["admin"]],
];
type PseudoRow = { label: string; group: string; help: string; key: string };
const pseudoOf = (module: string): PseudoRow | undefined => (Object.prototype.hasOwnProperty.call(PSEUDO_ROWS, module) ? PSEUDO_ROWS[module] : undefined);
const GROUP_OF = new Map<string, string>(MODULE_GROUPS.flatMap(([g, ms]) => ms.map((m) => [m, g] as [string, string])));
const groupFor = (module: string): string => GROUP_OF.get(module) ?? "Other";
const niceName = (m: string): string => m.replace(/-/g, " ").replace(/^\w/, (x) => x.toUpperCase());

/** A row's level from its two switches. */
export function levelOf(normal: boolean, high: boolean): Level {
  return normal ? (high ? "high" : "normal") : "off";
}

type ModuleCount = { module: string; normal: number; high: number; canHigh: boolean };

/** Can a call to this normal route turn high-risk by what it sends (switching a record off, a price, a contact)? */
function canTurnHigh(r: CatalogRoute): boolean {
  return (r.body ?? []).some((k) => tierFor(r, { [k]: false }).tier === "high") || !!r.sends?.length;
}

/** Every catalog module the AI can change something in (normal or high-risk), with its counts; canHigh = its High-risk switch has something to allow (Hookka #1812). */
export function catalogModules(): ModuleCount[] {
  const out = new Map<string, ModuleCount>();
  for (const r of WRITE_CATALOG) {
    if (r.tier === "never") continue;
    const m = out.get(r.module) ?? { module: r.module, normal: 0, high: 0, canHigh: false };
    if (r.tier === "high") m.high += 1;
    else m.normal += 1;
    m.canHigh ||= r.tier === "high" || canTurnHigh(r);
    out.set(r.module, m);
  }
  return [...out.values()].sort((a, b) => a.module.localeCompare(b.module));
}

/** Every row the page can set: the catalog modules and the named-action rows. */
export function planModules(): ModuleCount[] {
  return [...catalogModules(), ...Object.keys(PSEUDO_ROWS).map((m) => ({ module: m, normal: 1, high: 0, canHigh: false }))];
}

/** A preset as the full list of switches it sets. */
export function presetSwitches(preset: Preset, modules = planModules()): SwitchSet[] {
  return modules.map((m) => ({ module: m.module, normal: preset !== "read", high: preset === "full" && m.canHigh }));
}

/** Which preset the rows match, or "custom". */
export function currentPreset(rows: { hasHigh: boolean; level: Level }[]): Preset | "custom" {
  if (rows.every((r) => r.level === "off")) return "read";
  if (rows.every((r) => r.level === "normal")) return "everyday";
  if (rows.every((r) => r.level === (r.hasHigh ? "high" : "normal"))) return "full";
  return "custom";
}

/** The rows as they stand now, grouped and labelled, in page order. */
export async function readPlan(db: Db): Promise<Plan> {
  const mods = catalogModules();
  const [sw, act] = await Promise.all([moduleSwitches(db, mods.map((m) => m.module)), actionSwitches(db)]);
  const pseudoOn: Record<string, boolean> = { "@mail-reply": act.mail_reply, "@notes": act.note };
  const order = new Map<string, number>(MODULE_GROUPS.map(([g], i) => [g, i]));
  const rows = planModules()
    .map((m): PlanRow => {
      const p = pseudoOf(m.module);
      const s = p ? { on: pseudoOn[m.module] ?? false, high: false } : (sw[m.module] ?? { on: false, high: false });
      return {
        module: m.module,
        label: p ? p.label : niceName(m.module),
        group: p ? p.group : groupFor(m.module),
        normal: m.normal,
        high: m.high,
        hasHigh: m.canHigh,
        level: levelOf(s.on, s.on && s.high),
        help: p ? p.help : `${m.normal} normal · ${m.high} high-risk changes`,
      };
    })
    .sort((a, b) => (order.get(a.group) ?? 99) - (order.get(b.group) ?? 99) || a.label.localeCompare(b.label));
  return { rows, preset: currentPreset(rows), main: act.master };
}

/** Check a list from the page: known rows only, each once, High only where the row has high-risk changes. High implies Normal. */
export function validateSwitchList(list: unknown): { ok: true; list: SwitchSet[] } | { ok: false; error: string } {
  if (!Array.isArray(list) || list.length === 0) return { ok: false, error: "switches must be a non-empty list of {module, normal, high}" };
  if (list.length > 500) return { ok: false, error: "too many switches" };
  const known = new Map(planModules().map((m) => [m.module, m]));
  const seen = new Set<string>();
  const out: SwitchSet[] = [];
  for (const raw of list as unknown[]) {
    const r = (raw ?? {}) as { module?: unknown; normal?: unknown; high?: unknown };
    const m = typeof r.module === "string" ? known.get(r.module) : undefined;
    if (!m) return { ok: false, error: `unknown module: ${String(r.module)}` };
    if (seen.has(m.module)) return { ok: false, error: `module listed twice: ${m.module}` };
    seen.add(m.module);
    if (typeof r.normal !== "boolean" || typeof r.high !== "boolean") return { ok: false, error: `${m.module}: normal and high must be true / false` };
    if (r.high && !m.canHigh) return { ok: false, error: `${m.module} has no high-risk changes` };
    out.push({ module: m.module, normal: r.normal || r.high, high: r.high });
  }
  return { ok: true, list: out };
}

/**
 * Write a list of switches (and optionally the main switch) in ONE transaction. Only what actually changes is
 * written; the changes are returned so the caller audits each one. Same app_settings keys as the single-switch
 * endpoints, so nothing else reads them differently.
 */
export async function applySwitchList(db: Db, list: SwitchSet[], main?: boolean): Promise<SwitchChange[]> {
  const mods = catalogModules();
  const [sw, act] = await Promise.all([moduleSwitches(db, mods.map((m) => m.module)), actionSwitches(db)]);
  const pseudoNow: Record<string, boolean> = { "@mail-reply": act.mail_reply, "@notes": act.note };
  const changes: SwitchChange[] = [];
  const want = (key: string, label: string, from: boolean, to: boolean): void => {
    if (from !== to) changes.push({ key, label, from, to });
  };
  for (const r of list) {
    const p = pseudoOf(r.module);
    if (p) {
      want(p.key, p.label, pseudoNow[r.module] ?? false, r.normal);
      continue;
    }
    const cur = sw[r.module] ?? { on: false, high: false };
    want(moduleSwitchKey(r.module, false), niceName(r.module), cur.on, r.normal);
    want(moduleSwitchKey(r.module, true), `${niceName(r.module)} (high-risk)`, cur.high, r.high);
  }
  if (typeof main === "boolean") want(ACTIONS_KEY, "Allow AI actions (main switch)", act.master, main);
  if (!changes.length) return changes;
  const at = new Date().toISOString();
  await db.batch(
    changes.map((ch) =>
      db
        .prepare(
          `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(ch.key, ch.to ? "true" : "false", at),
    ),
  );
  return changes;
}
