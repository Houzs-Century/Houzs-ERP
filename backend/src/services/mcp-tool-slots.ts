import type { AuthUser } from "./auth";
import type { DocRead } from "./mcp-get-document";
import type { RouteWriteDeps } from "./mcp-route-writes";

type Obj = Record<string, unknown>;

/** What a slot tool gets from the connector: the person, their reads and the one write pipeline. Never the raw request. */
export type SlotDeps = {
  user: AuthUser;
  company: string | null;
  origin: string;
  today: string;
  now: number;
  read(path: string, query?: Obj): Promise<DocRead>;
  route: RouteWriteDeps;
};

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
export type ToolRegisterCtx = { area: "quality" | "write" | "approvals" | "proactive" };

/** The registry routes/mcp.ts builds once: every registered tool, listed after the built-in tools, and its runner. */
export function toolRegistry(): ToolServer & { tools: SlotToolDef[]; runnerOf(name: string): SlotRun | undefined } {
  const tools: SlotToolDef[] = [];
  const runs = new Map<string, SlotRun>();
  return {
    tools,
    tool(def, run) {
      if (runs.has(def.name)) throw new Error(`AI Connector tool registered twice: ${def.name}`);
      tools.push(def);
      runs.set(def.name, run);
    },
    runnerOf: (name) => runs.get(name),
  };
}
