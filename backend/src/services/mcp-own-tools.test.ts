import { describe, expect, it } from "vitest";
import { ATTACH_KINDS, type AttachKind } from "./mcp-attachments";
import { ACTION_ALLOWLIST } from "./mcp-inner";
import { SO_LINE_PHOTO } from "./mcp-line-photos";
import OWN from "./mcp-own-tools.json";
import { WRITE_CATALOG } from "./mcp-route-catalog";
import { MCP_TOOLS } from "../routes/mcp";

const KIND_TOOL: Record<string, string> = { meeting: "propose_meeting", email: "propose_email", mail_reply: "propose_mail_reply", note: "propose_note" };
const own = OWN.routes as Record<string, string>;

describe("the routes a named tool does, that propose_change may not (owner 2026-12-25)", () => {
  it("lists exactly the registered attachment places and the armed kinds the catalogue closes", () => {
    const closed = new Set(WRITE_CATALOG.filter((r) => r.tier === "never").map((r) => `${r.method} ${r.path}`));
    const want = [
      ...(Object.values(ATTACH_KINDS) as AttachKind[]).map((k) => [k.target.route, "propose_attachment"]),
      [SO_LINE_PHOTO.route, "propose_line_photo"],
      ...ACTION_ALLOWLIST.map((a) => [`${a.method} ${a.path}`, KIND_TOOL[a.kind]]),
    ].filter(([route]) => closed.has(route));
    expect(own).toEqual(Object.fromEntries(want));
  });

  it("every tool it names exists", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    for (const tool of new Set(Object.values(own))) expect(names).toContain(tool);
  });
});
