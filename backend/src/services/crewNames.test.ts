import { describe, expect, it } from "vitest";
import type { Env } from "../types";
import { crewJsonNames, crewNameSqlArms, crewNamesOfUser } from "./crewNames";
import { getUserPhasesOnProject } from "./projects";

type Fleet = { user_id: number; name: string | null; full_name: string | null };

const NO_IDS = {
  setup_driver_user_id: null, setup_helper_1_id: null, setup_helper_2_id: null,
  dismantle_driver_user_id: null, dismantle_helper_1_id: null, dismantle_helper_2_id: null,
};
const crew = (name: string) => JSON.stringify({ lorry_crew: [{ plate: "ABC1234", drivers: [{ name, phone: "" }], helpers: [] }] });

function envWith(fleet: Fleet[], project: Record<string, unknown> = {}): Env {
  const prepare = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      bind: (...a: unknown[]) => { args = a; return stmt; },
      first: async () => ({ ...NO_IDS, setup_crew: null, dismantle_crew: null, ...project }),
      all: async () => ({ results: sql.includes("scm.drivers") && sql.includes("scm.helpers") ? fleet.filter((f) => f.user_id === args[0]) : [] }),
    };
    return stmt;
  };
  return { DB: { prepare } } as unknown as Env;
}

const DRIVER: Fleet = { user_id: 5, name: "Zed", full_name: "Zedekiah Bin Example" };
const LOGIN = "ZEDEKIAH BIN EXAMPLE";

describe("a crew member is matched by the login name and by both Fleet names", () => {
  it("collects the login, short and full name once each", async () => {
    expect(await crewNamesOfUser(envWith([DRIVER]), 5, LOGIN)).toEqual(["zedekiah bin example", "zed"]);
    expect(await crewNamesOfUser(envWith([]), 5, LOGIN)).toEqual(["zedekiah bin example"]);
    expect(await crewNamesOfUser(envWith([{ user_id: 5, name: " ", full_name: null }]), 5, null)).toEqual([]);
  });

  it.each(["Zed", "Zedekiah Bin Example"])("a dismantle crewed as %s is this driver's", async (typed) => {
    const env = envWith([DRIVER], { dismantle_crew: crew(typed) });
    expect(await getUserPhasesOnProject(env, 1, 5, LOGIN)).toEqual(["dismantle"]);
  });

  it("another person's short name opens nothing", async () => {
    const env = envWith([DRIVER, { user_id: 6, name: "Yan", full_name: "Yan Example" }], { dismantle_crew: crew("Yan") });
    expect(await getUserPhasesOnProject(env, 1, 5, LOGIN)).toEqual([]);
    expect(await getUserPhasesOnProject(env, 1, 6, "YAN EXAMPLE")).toEqual(["dismantle"]);
  });

  it("a name matches whole, never as part of a longer one", () => {
    expect(crewJsonNames(crew("Zedekiah Bin Example"), ["zed"])).toBe(false);
    expect(crewJsonNames(crew("Zed"), [])).toBe(false);
    expect(crewJsonNames(null, ["zed"])).toBe(false);
  });

  it("the SQL arms carry one bind per placeholder", () => {
    const { arms, binds } = crewNameSqlArms(["zed", "zedekiah bin example"]);
    expect(arms.join(" ").split("?").length - 1).toBe(binds.length);
    expect(binds).toEqual(['%"zed"%', '%"zed"%', '%"zedekiah bin example"%', '%"zedekiah bin example"%']);
    expect(crewNameSqlArms([])).toEqual({ arms: [], binds: [] });
  });
});
