import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keptScreen, restoredScreen } from "./MobileApp";

const at = (screen: { t: string; key?: string }) => restoredScreen({ tab: "orders", screen });

describe("the screen put back after a version reload", () => {
  it("is the one left", () => {
    expect(at({ t: "so-detail" })).toEqual({ t: "so-detail" });
    expect(restoredScreen(null)).toBeNull();
  });

  it("is home when it can no longer open", () => {
    expect(at({ t: "a-screen-since-removed" })).toEqual({ t: "tab" });
    expect(at({ t: "module", key: "a-list-since-removed" })).toEqual({ t: "tab" });
  });
});

describe("what of a screen is kept", () => {
  const row = { id: "a1", do_number: "DO-1", debtor_name: "A Customer", phone: "0123" };

  it("is ids, never the record", () => {
    expect(keptScreen({ t: "module-detail", key: "delivery-orders-mfg", title: "DO", row })).toEqual(
      { t: "module-detail", key: "delivery-orders-mfg", title: "DO", row: { id: "a1", do_number: "DO-1" } });
    expect(keptScreen(JSON.parse('{"t":"new-so","mode":"new","scanPrefill":{"customerName":"A Customer"}}'))).toEqual({ t: "new-so", mode: "new" });
    const kept = keptScreen({ t: "service", opened: { id: 1, backLabel: "DO", returnTo: { t: "module-detail", key: "delivery-orders-mfg", title: "DO", row } } });
    expect(JSON.stringify(kept)).not.toContain("A Customer");
  });

  it("is the list when the record cannot be read again from its id", () => {
    expect(keptScreen({ t: "module-detail", key: "members", title: "Members", row })).toEqual({ t: "module", key: "members", title: "Members" });
  });

  it("names the document screens that read by id", () => {
    const src = readFileSync(join(process.cwd(), "src/mobile/MobileModuleDetail.tsx"), "utf8");
    const docs = src.slice(src.indexOf("const DOC_MODULES"), src.indexOf("function docId("));
    const keys = [...docs.matchAll(/^ {2}"?([a-z-]+)"?: \{$/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(10);
    for (const key of keys) {
      expect(keptScreen({ t: "module-detail", key: key!, title: "x", row }).t, key).toBe("module-detail");
    }
  });
});
