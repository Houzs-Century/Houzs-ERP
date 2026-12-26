import { describe, expect, it } from "vitest";
import { isOwnTrailRow, ownTrailOr, ownTrailSql, seesAllHistory } from "./own-history";

const me = { staffId: "staff-1", name: "aina_b" };

describe("own change history", () => {
  it("everybody's history is Super Admin only", () => {
    expect(seesAllHistory({ permissions: ["*"] })).toBe(true);
    expect(seesAllHistory({ permissions_set: new Set(["settings.manage", "scm.changelog.read"]) })).toBe(false);
    expect(seesAllHistory(null)).toBe(false);
  });

  it("a trail row is own by staff id or unshared name, never when made under another sign-in", () => {
    expect(isOwnTrailRow(me, { actor_id: "staff-1", actor_name_snapshot: "Former Name" })).toBe(true);
    expect(isOwnTrailRow(me, { actor_name_snapshot: "Aina_B [acting: Manager]" })).toBe(true);
    expect(isOwnTrailRow(me, { actor_name_snapshot: "Aina_Bakar" })).toBe(false);
    expect(isOwnTrailRow(me, { actor_id: "staff-1", actor_name_snapshot: "Aina_B [login-as by Boss]" })).toBe(false);
  });

  it("a person nothing can be matched to gets no rows", () => {
    const nobody = { staffId: null, name: null };
    expect(ownTrailSql(nobody).sql).toBe(" AND 1 = 0");
    expect(ownTrailOr(nobody)).toBeNull();
    expect(isOwnTrailRow(nobody, { actor_name_snapshot: "" })).toBe(false);
  });

  it("wildcard characters in a name are matched as text", () => {
    expect(ownTrailSql(me).binds).toContain("aina\\_b [acting: %");
  });
});
