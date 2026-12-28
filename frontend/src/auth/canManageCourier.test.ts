import { describe, expect, it } from "vitest";
import type { AuthUser } from "../types";
import { canManageCourier } from "./salesAccess";

const user = (over: Partial<AuthUser>): AuthUser => ({ permissions: [], position_capabilities: [], ...over } as unknown as AuthUser);
const ticked = { position_capabilities: ["scm.do.courier_manage"] };

describe("canManageCourier", () => {
  it("lets the holder of Courier manage create SPX orders, and a session with *", () => {
    expect(canManageCourier(user(ticked))).toBe(true);
    expect(canManageCourier(user({ permissions: ["*"] }))).toBe(true);
  });

  it("refuses Courier view, the other DO ticks and nobody", () => {
    expect(canManageCourier(user({ permissions: ["scm.access"], position_capabilities: ["scm.do.courier_view", "scm.do.load", "scm.do.dispatch"] }))).toBe(false);
    expect(canManageCourier(null)).toBe(false);
  });

  it("refuses Sales staff even when ticked", () => {
    expect(canManageCourier(user({ ...ticked, department_name: "Sales" }))).toBe(false);
  });
});
