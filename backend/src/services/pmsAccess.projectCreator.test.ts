import { describe, expect, it } from "vitest";
import { canCreateEvent, projectCreatorTickRefusal } from "./pmsAccess";

/* Owner 2026-12-10: who may open a project is the member page's "Can open
   projects" tick, not a rule on Role, Title or email, and only someone ticked
   who manages members may change a tick. */
describe("canCreateEvent follows the tick", () => {
  it("passes a ticked member only", () => {
    expect(canCreateEvent({ can_create_projects: true })).toBe(true);
    expect(canCreateEvent({ can_create_projects: false })).toBe(false);
    expect(canCreateEvent({})).toBe(false);
    expect(canCreateEvent(null)).toBe(false);
    expect(canCreateEvent(undefined)).toBe(false);
  });

  it("the old rule no longer opens it: a BD role or the Owner title without the tick", () => {
    const bdRole = { role_name: "BD Exec", position_name: "Operation Executive", can_create_projects: false };
    const ownerTitle = { role_name: "Owner", position_name: "Owner", permissions: ["*"], can_create_projects: false };
    expect(canCreateEvent(bdRole)).toBe(false);
    expect(canCreateEvent(ownerTitle)).toBe(false);
  });
});

describe("projectCreatorTickRefusal", () => {
  it("lets a ticked member who manages members change a tick", () => {
    expect(projectCreatorTickRefusal({ can_create_projects: true, permissions: ["users.manage"] })).toBeNull();
    expect(projectCreatorTickRefusal({ can_create_projects: true, permissions: ["*"] })).toBeNull();
  });

  it("refuses full access without the tick, so other Super Admins cannot open it for each other", () => {
    expect(projectCreatorTickRefusal({ can_create_projects: false, permissions: ["*"] })).toBe(
      "Only someone who can open projects may change who can open projects.",
    );
    expect(projectCreatorTickRefusal({ permissions: ["*"] })).not.toBeNull();
  });

  it("refuses a ticked member who does not manage members", () => {
    expect(projectCreatorTickRefusal({ can_create_projects: true, permissions: ["projects.write"] })).toBe(
      "Only someone who manages members may change who can open projects.",
    );
  });
});
