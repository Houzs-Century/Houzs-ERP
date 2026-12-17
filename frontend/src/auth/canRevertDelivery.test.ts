import { describe, expect, it } from "vitest";
import type { AuthUser } from "../types";
import { canRevertDelivery } from "./salesAccess";

const user = (over: Partial<AuthUser>): AuthUser => ({ permissions: [], position_capabilities: [], ...over } as unknown as AuthUser);

describe("canRevertDelivery", () => {
  it("shows Undo delivered to a position holding the Revert dispatch capability", () => {
    expect(canRevertDelivery(user({ position_capabilities: ["scm.do.revert"] }))).toBe(true);
  });

  it("shows it to a Super Admin or Owner, whose session carries * and no capability rows", () => {
    expect(canRevertDelivery(user({ permissions: ["*"] }))).toBe(true);
  });

  it("hides it from everyone else, whatever else they may do to a delivery", () => {
    expect(canRevertDelivery(user({ permissions: ["scm.access"], position_capabilities: ["scm.do.load", "scm.do.dispatch", "scm.do.problems"] }))).toBe(false);
    expect(canRevertDelivery(null)).toBe(false);
  });
});
