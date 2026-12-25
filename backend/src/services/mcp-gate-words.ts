import type { RouteGate } from "./mcp-route-catalog";
import { getPageDef } from "./pageAccess";
import { PERMISSIONS } from "./permissions";

const quoted = (s: string): string => `"${s}"`;
const permission = (key: string): string => {
  const p = PERMISSIONS.find((x) => x.key === key);
  return p ? `${quoted(p.label)} (${p.resource})` : quoted(key.replace(/[._]/g, " "));
};
const page = (key: string): string => quoted(getPageDef(key)?.label ?? key.split(".").at(-1)?.replace(/_/g, " ") ?? key);

/** The access a route asks for, in the words Team > Positions and Roles use, never a code name. */
export function gateWords(g: RouteGate): string {
  const [first = ""] = g.args;
  if (g.kind === "scmAreaGuard") return `edit access to ${page(first)}`;
  if (g.kind === "requirePageAccess") return `${g.args[1] === "full" ? "full access" : "access"} to ${page(first)}`;
  if (g.kind === "requireScmAccess") return "access to Supply Chain Management";
  if (g.kind === "requireHrRead") return "access to the employee records";
  if (g.args.length) return `the permission ${g.args.map(permission).join(" or ")}`;
  return "a permission";
}
