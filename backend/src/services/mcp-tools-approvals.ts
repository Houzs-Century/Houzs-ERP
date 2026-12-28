import type { SlotDeps, SlotOut, ToolRegisterCtx, ToolServer } from "./mcp-tool-slots";

type Obj = Record<string, unknown>;

/** The tool that answers "what changed in the ERP": the whole-system feed, read as the person (GET /api/audit-feed). */
export const SYSTEM_CHANGES_TOOL = "system_changes";

const s = (v: unknown): string => (v === undefined || v === null ? "" : String(v));

/** The feed query from the tool's arguments, bounded the way the route bounds it. */
export function feedQuery(args: Obj): Record<string, string> {
  const q: Record<string, string> = {};
  const h = Number(args.hours);
  q.hours = String(Number.isFinite(h) && h > 0 ? Math.min(Math.floor(h), 720) : 24);
  const l = Number(args.limit);
  q.limit = String(Number.isFinite(l) && l > 0 ? Math.min(Math.floor(l), 100) : 50);
  if (typeof args.module === "string" && args.module.trim()) q.module = args.module.trim().slice(0, 40);
  if (typeof args.search === "string" && args.search.trim()) q.q = args.search.trim().slice(0, 60);
  if (args.include_system === true) q.author = "all";
  return q;
}

type Item = { at: string; who: string; module: string; kind: string; doc: string; action: string; summary: string; fields: { field: string; from: string; to: string }[] };

/** One change as a line (and its fields beneath). */
export function changeLine(i: Item): string {
  const head = `- ${i.at.slice(0, 16).replace("T", " ")} ${i.who} | ${i.module} ${i.kind}${i.doc ? ` ${i.doc}` : ""} | ${i.action}${i.summary ? ` | ${i.summary}` : ""}`;
  const f = i.fields.slice(0, 8).map((x) => `    ${x.field}: ${x.from} -> ${x.to}`);
  return [head, ...f, ...(i.fields.length > 8 ? [`    (+${i.fields.length - 8} more fields)`] : [])].join("\n");
}

async function runSystemChanges(deps: SlotDeps, _name: string, args: Obj): Promise<SlotOut> {
  const query = feedQuery(args);
  const r = await deps.read("/api/audit-feed", query);
  const target = `audit-feed ${query.hours}h${query.module ? ` ${query.module}` : ""}`;
  if (!r.ok) return { text: r.message, isError: true, status: r.status, note: r.note, target };
  const v = (r.value && typeof r.value === "object" ? r.value : {}) as { items?: Item[]; modules?: string[] };
  const items = Array.isArray(v.items) ? v.items : [];
  const modules = Array.isArray(v.modules) ? v.modules : [];
  const scope = `Modules you can see: ${modules.length ? modules.join(", ") : "none"}. Changes in other modules are not shown to you.`;
  if (items.length === 0) return { text: `No changes in the last ${query.hours} hours${query.module ? ` in ${query.module}` : ""}.\n${scope}`, isError: false, status: 200, note: "0 changes", target };
  const text = [`${items.length} change(s) in the last ${query.hours} hours, newest first${query.author ? "" : " (people only; include_system=true adds automatic ones)"}:`, ...items.map(changeLine), scope].join("\n");
  return { text, isError: false, status: 200, note: `${items.length} changes`, target };
}

/** Registers the AI Connector tools of the approvals work area. Called once by routes/mcp.ts. */
export function registerApprovalTools(server: ToolServer, _ctx: ToolRegisterCtx): void {
  server.tool(
    {
      name: SYSTEM_CHANGES_TOOL,
      title: "What changed in the ERP",
      description:
        "Who changed what across the ERP (sales orders, POs, DOs, GRNs, stock, accounting, HR, projects, announcements), newest first, with field before -> after. A Super Admin sees everybody's changes; anyone else sees only the changes they made themselves. Only the modules this person may read are included; sign-in, users, roles and connector events are Super Admin only; bank, IC, PIN and secret fields are never shown. Default: last 24 hours, people only.",
      inputSchema: {
        type: "object",
        properties: {
          hours: { type: "number", description: "Look back this many hours (1-720, default 24)." },
          module: { type: "string", description: "Only this module, e.g. sales-orders, purchasing, delivery, inventory, accounting, hr, payroll, projects, communication, security." },
          search: { type: "string", description: "Text to find in the document number, person, action or summary." },
          include_system: { type: "boolean", description: "Also list automatic (system) changes. Default false." },
          limit: { type: "number", description: "At most this many changes (1-100, default 50)." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    runSystemChanges,
  );
}
