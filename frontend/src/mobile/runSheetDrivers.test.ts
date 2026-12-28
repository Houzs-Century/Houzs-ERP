import { describe, expect, test } from "vitest";
import { runSheetDrivers } from "./runSheetDrivers";

const ZED = { id: "d1", name: "Zed", full_name: "Zedekiah Bin Example" };
const YAN = { id: "d2", name: "Yan", full_name: "Yan Example" };
const labels = (fleet: Array<typeof ZED>, names: Array<string | null>) => runSheetDrivers(fleet).choices(names).map((c) => c.label);

describe("the run-sheet driver filter lists each driver once", () => {
  test("short name, full name and capitals are one choice, shown by the short name", () => {
    expect(labels([ZED, YAN], ["YAN EXAMPLE", "Zed", "ZEDEKIAH BIN EXAMPLE", "Zedekiah Bin Example", null])).toEqual(["Yan", "Zed"]);
  });

  test("picking a driver matches the rows under every spelling and nobody else's", () => {
    const { keyOf } = runSheetDrivers([ZED, YAN]);
    expect(["Zed", "ZEDEKIAH BIN EXAMPLE", "Yan", null].map((n) => keyOf(n) === keyOf("Zed"))).toEqual([true, true, false, false]);
  });

  test("without the Fleet list, only capitals and spacing fold", () => {
    expect(labels([], ["Zed", "ZEDEKIAH  BIN EXAMPLE", "Zedekiah Bin Example"])).toEqual(["Zed", "ZEDEKIAH  BIN EXAMPLE"]);
  });

  test("a two-driver crew stays its own choice", () => {
    expect(labels([ZED, YAN], ["Zed / Yan Example", "Zedekiah Bin Example / Yan", "Zed"])).toEqual(["Zed", "Zed / Yan"]);
  });

  test("two drivers sharing a short name are not merged", () => {
    expect(labels([ZED, { ...YAN, name: "Zed" }], ["Zedekiah Bin Example", "Yan Example"])).toHaveLength(2);
  });
});
