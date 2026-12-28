import { describe, expect, it } from "vitest";
import { isOwnTrailRow, ownTrailOr, ownTrailSql, seesAllHistory, trailOwnerOf } from "./own-history";

const me = { userId: 7, staffId: "staff-1", name: "aina_b" };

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

  it("the login id on a row decides, whatever name either side carries", () => {
    expect(isOwnTrailRow(me, { actor_user_id: 7, actor_name_snapshot: "Former Name" })).toBe(true);
    expect(isOwnTrailRow(me, { actor_user_id: "7", actor_name_snapshot: "Someone [login-as by Aina_B]" })).toBe(true);
    expect(isOwnTrailRow(me, { actor_user_id: 8, actor_id: "staff-1", actor_name_snapshot: "Aina_B" })).toBe(false);
  });

  it("a person nothing else can be matched to gets only rows carrying their login id", () => {
    const nobody = { userId: 9, staffId: null, name: null };
    expect(ownTrailSql(nobody)).toEqual({ sql: " AND actor_user_id = ?", binds: [9] });
    expect(ownTrailOr(nobody)).toBe("actor_user_id.eq.9");
    expect(isOwnTrailRow(nobody, { actor_name_snapshot: "" })).toBe(false);
  });

  it("wildcard characters in a name are matched as text", () => {
    expect(ownTrailSql(me).binds).toContain("aina\\_b [acting: %");
  });

  it("a display name the trails read as the system matches no rows by name", async () => {
    const db = { prepare: () => ({ bind: () => ({ all: async <T>() => ({ results: [] as T[] }) }) }) };
    expect((await trailOwnerOf(db, { id: 1, name: "System (delivery sync)" })).name).toBeNull();
    expect((await trailOwnerOf(db, { id: 1, name: "Aina" })).name).toBe("aina");
  });
});
