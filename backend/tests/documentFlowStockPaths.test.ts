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
    expect([...nodes.keys()].sort()).toEqual(["do:d18", "grn:g10", "pi:pi5", "po:p20", "so:2990-SO-2612-045"]);
    expect(edges).toEqual([
      { from: "po:p20", to: "grn:g10", kind: "full", linkage: "chain" },
      { from: "grn:g10", to: "pi:pi5", kind: "full", linkage: "chain" },
    ]);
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
});
