import type { AuthUser } from "./auth";
import { classifyPath } from "./mcp-access";
import { ATTACH_KINDS, type AttachKind } from "./mcp-attachments";
import { ACTION_ALLOWLIST } from "./mcp-inner";
import { SO_LINE_PHOTO } from "./mcp-line-photos";
import { beforePathFor, deadEnd, routeClosed, WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";
import { redactQuestion } from "./mcp-howto";
import { bodyRefusal, gatesPass, switchRefusal, tierFor } from "./mcp-route-writes";
import type { ActionSwitches, ModuleSwitches } from "./mcp-store";
import type { UploadTarget } from "./mcp-upload-targets";
import { uploadBlocked } from "./mcp-uploads";
import { isActionKind, kindAllowed, kindOffText, PROPOSE_TOOL } from "./mcp-write-actions";
import { isSettingsRoute, SETTINGS_ALLOWLIST, settingsRefusal } from "./mcp-write-fences";

type Obj = Record<string, unknown>;

export const WRITE_LIST_TOOL = "list_write_actions";
export const WRITE_LIST_PAGE = 100;

type Own = { tool: string; tier: string; off: (who: Who) => string | null };
const uploadOwn = (tool: string, t: UploadTarget): [string, Own] => [t.route, { tool, tier: "high", off: (w) => uploadBlocked(w.user, { master: w.actions.master, modules: w.modules }, t) }];
const keyOf = (r: CatalogRoute): string => `${r.method} ${r.path}`;

const settingKeys = (r: CatalogRoute): readonly string[] | undefined => (Object.prototype.hasOwnProperty.call(SETTINGS_ALLOWLIST, keyOf(r)) ? SETTINGS_ALLOWLIST[keyOf(r)].keys : undefined);

/** The catalogue routes one named tool does, with that tool: read from the attachment places and the armed kinds themselves, never written out here. */
export const OWN_TOOL: ReadonlyMap<string, Own> = new Map<string, Own>([
  ...(Object.entries(ATTACH_KINDS) as [string, AttachKind][]).map(([target, k]) => uploadOwn(`propose_attachment, target ${target}`, k.target)),
  uploadOwn("propose_line_photo", SO_LINE_PHOTO),
  ...ACTION_ALLOWLIST.flatMap((a): [string, Own][] => {
    const kind = a.kind;
    return isActionKind(kind) ? [[`${a.method} ${a.path}`, { tool: PROPOSE_TOOL[kind], tier: "set by the tool", off: (w) => (kindAllowed(kind, w.actions) ? null : kindOffText(kind, w.actions)) }]] : [];
  }),
]);

/** Why this action cannot be proposed by anyone, or null when it can: the same order of checks proposeRouteChange makes before it reads a record. */
export function closedWhy(r: CatalogRoute): string | null {
  if (OWN_TOOL.has(keyOf(r))) return null;
  if (r.tier === "never" || routeClosed(r)) return r.reason;
  if (isSettingsRoute(r) && !settingKeys(r)) {
    const setting = settingsRefusal(r, {});
    if (setting) return setting;
  }
  const stuck = deadEnd(r);
  if (stuck) return stuck;
  const params = Object.fromEntries((r.path.match(/:[A-Za-z_]\w*/g) ?? []).map((p) => [p.slice(1), "1"]));
  if (Object.keys(params).length && !r.before && !r.current && !r.removes) return "the ERP has no page the AI can read first, so it cannot check the record is yours to change";
  const page = beforePathFor(r, params);
  const readable = page ? classifyPath(page) : null;
  return readable && !readable.ok ? `the AI cannot read the record first: ${readable.reason}` : null;
}

const SAMPLE: Record<string, unknown> = { array: [], object: {}, boolean: true, integer: 1, number: 1 };
const sampleOf = (r: CatalogRoute, k: string): unknown => SAMPLE[(r.types?.[k] ?? "string").split("|")[0]] ?? "x1";

type Fields = { fields: string[] | null; notThroughAi: string[]; highFields: string[]; tier: string };

/** The fields the AI may really send, the ones it may not, and the ones that make a normal change high-risk: the same checks propose_change runs. */
function fieldsOf(r: CatalogRoute): Fields {
  const bare = { ...r, requireKeys: undefined, requireAll: undefined, requireBody: undefined };
  const refused = (r.body ?? []).filter((k) => bodyRefusal(bare, { [k]: sampleOf(r, k) }, true) !== null);
  const sendable = r.body?.filter((k) => !refused.includes(k)) ?? null;
  const raising = r.tier === "normal" ? (sendable ?? []).filter((k) => tierFor(r, { [k]: sampleOf(r, k) }).tier === "high") : [];
  const always = raising.length > 0 && raising.length === sendable?.length;
  return { fields: sendable, notThroughAi: refused, highFields: always ? [] : raising, tier: always ? "high" : r.tier };
}
const FIELDS: ReadonlyMap<CatalogRoute, Fields> = new Map(WRITE_CATALOG.map((r) => [r, fieldsOf(r)]));

export type WriteAction = { id: string; module: string; method: string; path: string; tier: string; fields: string[] | null; status: "open" | "closed"; reason?: string; tool?: string; needs?: string[]; mustSend?: Record<string, unknown>; notThroughAi?: string[]; highFields?: string[]; onlyKeys?: readonly string[]; youNow?: string };
type Who = { user: AuthUser; actions: ActionSwitches; modules: ModuleSwitches };

function actionOf(r: CatalogRoute, who: Who): WriteAction {
  const why = closedWhy(r);
  const own = OWN_TOOL.get(keyOf(r));
  const f = FIELDS.get(r) ?? fieldsOf(r);
  const byTool = own !== undefined && r.tier === "never";
  const base = { id: keyOf(r), module: r.module, method: r.method, path: r.path, tier: own?.tier ?? f.tier, fields: byTool ? null : f.fields };
  if (why !== null) return { ...base, status: "closed", reason: why };
  const only = settingKeys(r);
  const off = own ? own.off(who) : switchRefusal({ ...r, tier: f.tier as CatalogRoute["tier"] }, who.actions.master, who.modules);
  const gate = gatesPass(who.user, r.gates, r.method);
  const now = off ?? (gate.ok ? null : `Not available to your role: it needs ${gate.gate} in the ERP.`);
  return { ...base, status: "open", ...(own ? { tool: own.tool } : {}), ...(r.requireKeys ? { needs: r.requireKeys } : {}), ...(r.requireBody ? { mustSend: r.requireBody } : {}), ...(!byTool && f.notThroughAi.length ? { notThroughAi: f.notThroughAi } : {}), ...(!byTool && f.highFields.length ? { highFields: f.highFields } : {}), ...(only ? { onlyKeys: only } : {}), ...(now ? { youNow: now } : {}) };
}

/**
 * list_write_actions: every write the ERP has, from the catalogue itself, closed ones included with their reason
 * (owner 2026-12-25). Without a module or a search it gives the counts per module; otherwise the actions, a page at a time.
 */
export function listWriteActions(who: Who, args: Obj): { text: string; isError: boolean; target: string } {
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const module = text(args.module).toLowerCase();
  const search = text(args.search).toLowerCase();
  const status = text(args.status).toLowerCase();
  const page = Math.max(1, Math.trunc(Number(args.page ?? 1)) || 1);
  const all = WRITE_CATALOG.map((r) => actionOf(r, who));
  const target = redactQuestion([module, search ? "(search words not kept)" : "", status].filter(Boolean).join(" "));
  const names = [...new Set(all.map((a) => a.module))].sort();
  if (module && !names.includes(module)) return { text: `No module "${module}". Modules: ${names.join(", ")}.`, isError: true, target };
  if (status && status !== "open" && status !== "closed") return { text: "status is open or closed.", isError: true, target };
  const count = (list: readonly WriteAction[]) => ({ open: list.filter((a) => a.status === "open").length, closed: list.filter((a) => a.status === "closed").length });
  const total = count(all);
  if (!module && !search && !status) {
    return { text: JSON.stringify({ total, modules: Object.fromEntries(names.map((m) => [m, count(all.filter((a) => a.module === m))])), next: "Call again with module, search or status to get the actions." }), isError: false, target };
  }
  const words = search.split(/\s+/).filter(Boolean);
  const hits = all.filter((a) => (!module || a.module === module) && (!status || a.status === status) && words.every((w) => `${a.id} ${a.module} ${(a.fields ?? []).join(" ")} ${a.tool ?? ""}`.toLowerCase().includes(w)));
  const pages = Math.max(1, Math.ceil(hits.length / WRITE_LIST_PAGE));
  if (page > pages) return { text: `There is no page ${page}: this list has ${pages}.`, isError: true, target };
  return {
    text: JSON.stringify({
      total,
      found: { ...count(hits), page, pages },
      actions: hits.slice((page - 1) * WRITE_LIST_PAGE, page * WRITE_LIST_PAGE),
      next: `${page < pages ? `Pass page ${page + 1} for more. ` : ""}Propose an open one with propose_change {method, path, body}, only the listed fields, or with the tool it names. fields null = its fields cannot be sent through propose_change. needs = always send these. mustSend = send exactly this. notThroughAi = only the person sets these, in the ERP or on the approval card. highFields = sending one of these makes the change high-risk, as does switching a record off. youNow = why this person cannot use it today. Nothing is done until the person confirms.`,
    }),
    isError: false,
    target,
  };
}

/** The list_write_actions tool definition. */
export const WRITE_LIST_DEFINITION = {
  name: WRITE_LIST_TOOL,
  title: "What the AI can change in the ERP, and what it cannot",
  description: "Every change the ERP can make, straight from the write catalogue: id, module, method, path, risk tier, the fields it takes, open or closed, and for a closed one the reason. Without arguments it counts them per module. Use it before propose_change when you are not sure of the path or the fields, and to tell the person why something cannot be done through the AI. It changes nothing.",
  inputSchema: {
    type: "object",
    properties: {
      module: { type: "string", description: "A module from the counts, e.g. sales-orders" },
      search: { type: "string", description: "Words in the path, the module or a field, e.g. sales order remark" },
      status: { type: "string", enum: ["open", "closed"] },
      page: { type: "integer", minimum: 1, description: `${WRITE_LIST_PAGE} actions a page` },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
