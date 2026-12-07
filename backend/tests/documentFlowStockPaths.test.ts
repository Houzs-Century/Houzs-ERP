import { describe, expect, test } from "vitest";
import { foldStockPaths } from "../src/scm/routes/document-flow";

type Node = Parameters<typeof foldStockPaths>[0] extends Map<string, infer N> ? N : never;
type Edge = Parameters<typeof foldStockPaths>[1][number];

const node = (type: Node["type"], id: string, label: string, isAnchor = false): [string, Node] =>
  [`${type}:${id}`, { key: `${type}:${id}`, type, id, label, status: null, isAnchor }];

const read = {
  paths: [
    {
      doId: "d18", itemCode: "SOFA XAMMAR 2A(RHF)", qty: 1,
      steps: [
        { type: "po" as const, id: "p20", label: "2990-PO-2611-020", status: "RECEIVED" },
        { type: "grn" as const, id: "g10", label: "2990-GRN-2611-010", status: "POSTED" },
        { type: "st" as const, id: "st1", label: "2990-ST-2612-001", status: "POSTED" },
      ],
    },
    {
      doId: "d18", itemCode: "SOFA XAMMAR L(LHF)", qty: 1,
      steps: [{ type: "none" as const, id: null, label: "Opening stock / no source document", status: null }],
    },
  ],
  grns: [{ id: "g10", label: "2990-GRN-2611-010", status: "POSTED", poNo: "2990-PO-2611-020" }],
  pos: [{ id: "p20", label: "2990-PO-2611-020", status: "RECEIVED" }],
  pis: [{ id: "pi5", label: "2990-PI-2611-005", status: "POSTED", grnIds: ["g10"] }],
  grnPoId: new Map([["g10", "p20"]]),
};

describe("foldStockPaths - the purchase side of a pooled-stock DO comes from the lots it drew", () => {
  test("a DO / SO map gains the origin PO, GRN and Purchase Invoice, chained, and keeps every path", () => {
    const nodes = new Map([node("so", "2990-SO-2612-045", "2990-SO-2612-045"), node("do", "d18", "2990-DO-2612-018", true)]);
    const edges: Edge[] = [];
    const paths = foldStockPaths(nodes, edges, read, null);
    expect([...nodes.keys()].sort()).toEqual(["do:d18", "grn:g10", "opening:d18", "pi:pi5", "po:p20", "so:2990-SO-2612-045", "st:st1"]);
    expect(edges).toEqual([
      { from: "po:p20", to: "grn:g10", kind: "full", linkage: "chain" },
      { from: "grn:g10", to: "st:st1", kind: "full", linkage: "lot" },
      { from: "st:st1", to: "do:d18", kind: "full", linkage: "lot" },
      { from: "opening:d18", to: "do:d18", kind: "full", linkage: "lot" },
      { from: "grn:g10", to: "pi:pi5", kind: "full", linkage: "chain" },
    ]);
    expect(nodes.get("opening:d18")?.label).toBe("Opening stock / no source document");
    expect(paths.map((p) => [p.doLabel, p.steps.map((s) => s.label)])).toEqual([
      ["2990-DO-2612-018", ["2990-PO-2611-020", "2990-GRN-2611-010", "2990-ST-2612-001"]],
      ["2990-DO-2612-018", ["Opening stock / no source document"]],
    ]);
  });

  test("an order's own linked PO stays as it is and is not duplicated", () => {
    const nodes = new Map([node("do", "d18", "2990-DO-2612-018", true), node("po", "p20", "2990-PO-2611-020")]);
    const edges: Edge[] = [{ from: "so:x", to: "po:p20", kind: "value", linkage: "provenance" }];
    foldStockPaths(nodes, edges, read, null);
    expect([...nodes.values()].filter((n) => n.type === "po")).toHaveLength(1);
    expect(edges.filter((e) => e.from === "po:p20" && e.to === "grn:g10")).toHaveLength(1);
  });

  test("from the PO side the map links the PO to each DO its units reached, and drops other sources", () => {
    const nodes = new Map([node("po", "p20", "2990-PO-2611-020", true), node("do", "d18", "2990-DO-2612-018")]);
    const edges: Edge[] = [];
    const paths = foldStockPaths(nodes, edges, read, "p20");
    expect(edges).toEqual([{ from: "po:p20", to: "do:d18", kind: "full", linkage: "shipped" }]);
    expect(paths).toHaveLength(1);
    expect(foldStockPaths(nodes, edges, read, "p20")).toHaveLength(1);
    expect(edges).toHaveLength(1);
  });

  test("a path to a DO that is not on the map is not drawn", () => {
    const nodes = new Map([node("so", "s", "s")]);
    const edges: Edge[] = [];
    expect(foldStockPaths(nodes, edges, read, null)).toEqual([]);
    expect(nodes.size).toBe(1);
  });

  test("many DOs drawing one GRN through one transfer, and one DO drawing two GRNs, give each link once", () => {
    const step = (type: "po" | "grn" | "st", id: string) => ({ type, id, label: id, status: null });
    const many = {
      paths: [
        { doId: "d1", itemCode: "A", qty: 1, steps: [step("po", "p1"), step("grn", "g1"), step("st", "t1")] },
        { doId: "d2", itemCode: "A", qty: 2, steps: [step("po", "p1"), step("grn", "g1"), step("st", "t1")] },
        { doId: "d2", itemCode: "B", qty: 1, steps: [step("po", "p2"), step("grn", "g2")] },
      ],
      grns: [{ id: "g1", label: "g1", status: null, poNo: "p1" }, { id: "g2", label: "g2", status: null, poNo: "p2" }],
      pos: [{ id: "p1", label: "p1", status: null }, { id: "p2", label: "p2", status: null }],
      pis: [{ id: "pi1", label: "pi1", status: null, grnIds: ["g1", "g2"] }],
      grnPoId: new Map([["g1", "p1"], ["g2", "p2"]]),
    };
    const nodes = new Map([node("do", "d1", "d1"), node("do", "d2", "d2", true)]);
    const edges: Edge[] = [];
    foldStockPaths(nodes, edges, many, null);
    const pairs = edges.map((e) => `${e.from}>${e.to}`).sort();
    expect(pairs).toEqual([
      "grn:g1>pi:pi1", "grn:g1>st:t1", "grn:g2>do:d2", "grn:g2>pi:pi1",
      "po:p1>grn:g1", "po:p2>grn:g2", "st:t1>do:d1", "st:t1>do:d2",
    ]);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  test("a stock transfer can be the end of a path, so its own source shows on its map", () => {
    const nodes = new Map([node("st", "t9", "2990-ST-2612-009", true)]);
    const edges: Edge[] = [];
    const own = { ...read, paths: [{ doId: "t9", itemCode: "A", qty: 3, steps: [{ type: "grn" as const, id: "g10", label: "2990-GRN-2611-010", status: null }] }] };
    const paths = foldStockPaths(nodes, edges, own, null, "st");
    expect(edges.map((e) => `${e.from}>${e.to}:${e.linkage}`)).toEqual(["grn:g10>st:t9:lot", "po:p20>grn:g10:chain", "grn:g10>pi:pi5:chain"]);
    expect(paths[0].doLabel).toBe("2990-ST-2612-009");
    expect(nodes.get("st:t9")?.isAnchor).toBe(true);
  });
});
