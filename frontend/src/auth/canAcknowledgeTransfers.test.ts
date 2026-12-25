import { describe, expect, it } from "vitest";
import type { AuthUser } from "../types";
import { canAcknowledgeTransfers } from "./salesAccess";
import { isAwaitingAcknowledgement } from "../vendor/scm/lib/stock-queries";

const user = (over: Partial<AuthUser>): AuthUser => ({ permissions: [], position_capabilities: [], ...over } as unknown as AuthUser);

describe("canAcknowledgeTransfers", () => {
  it("is true only with the Acknowledge transfers capability", () => {
    expect(canAcknowledgeTransfers(user({ position_capabilities: ["scm.transfer.acknowledge"] }))).toBe(true);
    expect(canAcknowledgeTransfers(user({ position_capabilities: ["scm.grn.post", "scm.do.load"] }))).toBe(false);
    expect(canAcknowledgeTransfers(null)).toBe(false);
  });

  it("admits a wildcard caller, whose session carries no capability rows", () => {
    expect(canAcknowledgeTransfers(user({ permissions: ["*"] }))).toBe(true);
  });
});

describe("isAwaitingAcknowledgement", () => {
  const row = { status: "POSTED" as const, ack_required: true, acknowledged_at: null };

  it("is a posted transfer that needs an acknowledgement and has none", () => {
    expect(isAwaitingAcknowledgement(row)).toBe(true);
  });

  it("is not a transfer made before the step existed", () => {
    expect(isAwaitingAcknowledgement({ ...row, ack_required: false })).toBe(false);
    expect(isAwaitingAcknowledgement({ ...row, ack_required: undefined })).toBe(false);
  });

  it("is not an acknowledged or a cancelled transfer", () => {
    expect(isAwaitingAcknowledgement({ ...row, acknowledged_at: "2026-12-14T10:00:00Z" })).toBe(false);
    expect(isAwaitingAcknowledgement({ ...row, status: "CANCELLED" })).toBe(false);
  });
});
