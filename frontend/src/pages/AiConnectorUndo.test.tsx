import { describe, expect, it } from "vitest";
import { undoNote, type AiChange } from "./AiConnectorUndo";

const base: AiChange = { id: "mcpx_zz", at: "2026-12-17T01:00:00.000Z", name: "ZZTEST Staff", module: "fleet", title: "PATCH ZZTEST", status: "open", reason: "", putBack: "notes: (empty)", canUndo: true };

describe("AI changes: what a row says about Undo", () => {
  it("open says what Undo puts back; the other states say why there is no Undo", () => {
    expect(undoNote(base)).toBe("Undo puts back notes: (empty).");
    expect(undoNote({ ...base, status: "cannot", reason: "It changed lines or a list: put it back in the ERP." })).toMatch(/lines or a list/);
    expect(undoNote({ ...base, status: "window_passed" })).toMatch(/7 days/);
    expect(undoNote({ ...base, status: "undo_waiting" })).toMatch(/waiting for your Approve/);
    expect(undoNote({ ...base, status: "undone" })).toBe("Undone.");
    expect(undoNote({ ...base, status: "is_undo" })).toBe("This was an undo.");
  });
});
