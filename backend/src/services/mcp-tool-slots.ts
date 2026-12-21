import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import type { SqlRead } from "./mcp-sql-read";
import { proposeUpload, type UploadRequest } from "./mcp-uploads";
import { proposeRouteChange, type RouteOut, type RouteWriteDeps, type RouteWriteRequest } from "./mcp-route-writes";

type Obj = Record<string, unknown>;

/**
 * What a slot tool gets from the connector: the person, their reads, and ONE way to change anything: propose(),
 * which is proposeRouteChange (catalog tier, switches, the person's permission, the before-read), so the change
 * still waits for the person's confirm or in-ERP Approve. No raw write, no pending-row access, never the raw request.
 * sqlRead (read-only SQL, services/mcp-sql-read.ts) is set only for tools of the SQL_READ_AREAS; every other area gets undefined.
 */
export type SlotDeps = {
  user: AuthUser;
  company: string | null;
  origin: string;
  today: string;
  now: number;
  read(path: string, query?: Obj): Promise<DocRead>;
  propose(req: RouteWriteRequest): Promise<RouteOut>;
  sqlRead?: SqlRead;
  proposeUpload(req: UploadRequest): Promise<RouteOut>;
};

/** The work areas whose tools may run read-only SQL (owner 2026-12-17: alerts need document owners and their own tables). */
export const SQL_READ_AREAS: ReadonlySet<ToolArea> = new Set<ToolArea>(["proactive", "quality"]);

/** One tool's answer, in the shape every connector tool logs. */
export type SlotOut = { text: string; isError: boolean; status: number; note: string; target: string };

/** A tool definition as tools/list shows it. */
export type SlotToolDef = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Obj;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
  outputSchema?: Obj;
};

/** Runs one registered tool for one call. */
export type SlotRun = (deps: SlotDeps, name: string, args: Obj) => Promise<SlotOut>;

/** Where a work area registers its tools (routes/mcp.ts owns the one instance). */
export type ToolServer = { tool(def: SlotToolDef, run: SlotRun): void };

/** Fixed facts a work area may use while registering (not per call: per-call data comes in SlotDeps). */
export type ToolRegisterCtx = { area: ToolArea };

/** The four work areas that register tools. */
export type ToolArea = "quality" | "write" | "approvals" | "proactive";

/** The registry's whole surface: register (also per area), list, find a runner and the area a tool came from. */
export type ToolRegistry = ToolServer & {
  tools: SlotToolDef[];
  runnerOf(name: string): SlotRun | undefined;
  areaOf(name: string): ToolArea | undefined;
  isWrite(name: string): boolean;
  scoped(area: ToolArea): ToolServer;
};

/** The registry routes/mcp.ts builds once: every registered tool, listed after the built-in tools, and its runner. */
export function toolRegistry(builtIn: readonly string[] = []): ToolRegistry {
  const tools: SlotToolDef[] = [];
  const runs = new Map<string, SlotRun>();
  const areas = new Map<string, ToolArea>();
  const taken = new Set(builtIn);
  const add = (def: SlotToolDef, run: SlotRun, area?: ToolArea): void => {
    if (taken.has(def.name)) throw new Error(`AI Connector tool name already used by a built-in tool: ${def.name}`);
    if (runs.has(def.name)) throw new Error(`AI Connector tool registered twice: ${def.name}`);
    tools.push(def);
    runs.set(def.name, run);
    if (area) areas.set(def.name, area);
  };
  return {
    tools,
    tool: (def, run) => add(def, run),
    runnerOf: (name) => runs.get(name),
    areaOf: (name) => areas.get(name),
    isWrite: (name) => tools.some((t) => t.name === name && t.annotations.readOnlyHint === false),
    scoped: (area) => ({ tool: (def, run) => add(def, run, area) }),
  };
}

/** Throws when two tools in the final list share a name; returns the list unchanged. */
export function assertUniqueToolNames<T extends { name: string }>(tools: T[]): T[] {
  const seen = new Set<string>();
  for (const t of tools) {
    if (seen.has(t.name)) throw new Error(`AI Connector tool name listed twice: ${t.name}`);
    seen.add(t.name);
  }
  return tools;
}

/** Builds a tool's SlotDeps field by field: the write pipeline is reachable only through proposeRouteChange and proposeUpload; sqlRead only for SQL_READ_AREAS. */
export function slotDepsOf(base: Omit<SlotDeps, "propose" | "proposeUpload" | "sqlRead">, route: RouteWriteDeps, area?: ToolArea, sqlRead?: SqlRead): SlotDeps {
  return {
    ...(area !== undefined && SQL_READ_AREAS.has(area) && sqlRead ? { sqlRead } : {}),
    user: base.user,
    company: base.company,
    origin: base.origin,
    today: base.today,
    now: base.now,
    read: base.read,
    propose: (req) => proposeRouteChange(route, req),
    proposeUpload: (req) => proposeUpload(route, req),
  };
}
