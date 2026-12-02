import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  AssignedSoCell,
  assignmentTitle,
  CommittedBatchCell,
  DeliveredCell,
  DocumentLinesExpansion,
  sourcePoTitle,
  type DocumentDrillLine,
} from "./DocumentLinesExpansion";

afterEach(cleanup);

const line = (over: Partial<DocumentDrillLine> = {}): DocumentDrillLine => ({
  itemGroup: "mattress",
  code: "MAT-001",
  description: "Mattress",
  description2: null,
  variants: null,
  qty: 1,
  amountSen: 100000,
  ...over,
});

describe("Delivered chips — no x1", () => {
  it("omits the multiplier for a single unit", () => {
    render(<DeliveredCell dos={[{ doNo: "2990-DO-2607-022", qty: 1 }]} />);
    expect(screen.getByText("2990-DO-2607-022")).toBeTruthy();
    expect(screen.queryByText(/x1/)).toBeNull();
  });

  it("still shows the multiplier above one", () => {
    render(<DeliveredCell dos={[{ doNo: "2990-DO-2607-024", qty: 3 }]} />);
    expect(screen.getByText(/x3/)).toBeTruthy();
  });

  it("applies the same rule inside the drill-down", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showDelivered
        lines={[line({ deliveredDos: [{ doNo: "2990-DO-2607-022", qty: 1 }] })]}
      />,
    );
    expect(screen.getByText("2990-DO-2607-022")).toBeTruthy();
    expect(screen.queryByText(/x1/)).toBeNull();
  });
});

describe("Assigned SO — the caption is gone, the warning is not", () => {
  const mrpOnly = [{ soDocNo: "2990-SO-2607-010", deliveryDate: null, locked: false }];

  it("prints no MRP-guess caption in the drill-down", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: mrpOnly, sourceLinked: false })]}
      />,
    );
    expect(screen.queryByText(/MRP guess/i)).toBeNull();
    expect(screen.queryByText(/not linked/i)).toBeNull();
  });

  it("MRP's order is a plain chip - no '~' - and the tooltip says it is MRP's (owner 2026-11-19)", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: mrpOnly, sourceLinked: false })]}
      />,
    );
    expect(screen.queryByText("~", { exact: false })).toBeNull();
    expect(container.querySelector('[title*="Assigned by MRP now"]')).toBeTruthy();
  });

  it("says so in the tooltip when a non-floating chip has no stored link", () => {
    const { container } = render(
      <AssignedSoCell
        assignments={[{ soDocNo: "SO-2607-004", deliveryDate: null, locked: true }]}
        sourceLinked={false}
      />,
    );
    expect(screen.queryByText(/MRP guess · not linked/)).toBeNull();
    expect(container.querySelector('[title*="MRP allocation"]')).toBeTruthy();
  });
});

// ── Three chip identities (Decision, docs/modules/purchase-order.md 2026-08-06) ──
//
// "Soft until DO, hard from DO": only a delivered chip may dress as execution.
// A stored PO→SO link is procurement provenance — muted, "bought for", never
// the word "Locked" — and an MRP allocation is floating: dashed, live,
// recomputed on every view. These pins keep provenance from re-hardening into
// execution on any surface.
describe("Three chip identities — anchored / provenance / floating", () => {
  const anchored = { soDocNo: "SO-ANCH", deliveryDate: null, locked: true, source: "delivered" as const };
  const provenance = { soDocNo: "SO-PROV", deliveryDate: null, locked: true, source: "linked" as const };
  const floating = { soDocNo: "SO-FLOT", deliveryDate: null, locked: false, source: "mrp" as const };

  const chipFor = (container: HTMLElement, soDocNo: string): HTMLElement => {
    const hit = Array.from(container.querySelectorAll<HTMLElement>("[title]")).find((el) =>
      el.textContent?.includes(soDocNo),
    );
    if (!hit) throw new Error(`no chip for ${soDocNo}`);
    return hit;
  };

  it("renders the three treatments distinctly in the header cell", () => {
    const { container } = render(
      <AssignedSoCell assignments={[anchored, provenance, floating]} sourceLinked />,
    );
    const a = chipFor(container, "SO-ANCH");
    const p = chipFor(container, "SO-PROV");
    const f = chipFor(container, "SO-FLOT");
    expect(a.className).toContain("bg-surface-2");
    expect(a.className).not.toContain("border-dashed");
    expect(a.title).toContain("Delivered");
    expect(p.className).toContain("bg-surface-dim");
    expect(p.className).not.toContain("border-dashed");
    expect(p.title).toContain("Bought for SO-PROV");
    expect(p.title).toContain("procurement provenance, not the live assignment");
    expect(p.title).not.toMatch(/locked/i);
    // MRP's order: a plain chip (owner 2026-11-19), saying it is MRP's.
    expect(f.className).not.toContain("border-dashed");
    expect(f.title).toContain("Assigned by MRP now");
    expect(a.className).not.toBe(p.className);
    expect(p.className).not.toBe(f.className);
    expect(f.className).not.toBe(a.className);
  });

  it("applies the same treatments in the drill-down assignment cell", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: [anchored, provenance, floating], sourceLinked: true })]}
      />,
    );
    expect(chipFor(container, "SO-ANCH").className).toContain("bg-surface-2");
    const p = chipFor(container, "SO-PROV");
    expect(p.className).toContain("bg-surface-dim");
    expect(p.title).toContain("procurement provenance");
    expect(p.title).not.toMatch(/locked/i);
    const f = chipFor(container, "SO-FLOT");
    expect(f.className).not.toContain("border-dashed");
    expect(f.textContent).not.toContain("~");
    expect(p.textContent).not.toContain("~");
  });

  it("keeps the identities in the paired per-SO sub-table", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({ assignedSos: [provenance, floating], deliveredDos: [] })]}
      />,
    );
    const p = chipFor(container, "SO-PROV");
    expect(p.className).toContain("bg-surface-dim");
    expect(p.title).toContain("Bought for SO-PROV");
    expect(chipFor(container, "SO-FLOT").title).toContain("Assigned by MRP now");
  });

  it("a stored link without source metadata degrades to provenance, not execution", () => {
    const { container } = render(
      <AssignedSoCell assignments={[{ soDocNo: "SO-OLD", deliveryDate: null, locked: true }]} />,
    );
    const c = chipFor(container, "SO-OLD");
    expect(c.className).toContain("bg-surface-dim");
    expect(c.title).not.toMatch(/locked/i);
  });
});

describe("Provenance slot beside execution (PR-3)", () => {
  const floating = { soDocNo: "SO-FLOT", deliveryDate: null, locked: false, source: "mrp" as const };
  const bought = { soDocNo: "SO-PROV", deliveryDate: "2026-09-01", locked: true, source: "linked" as const };

  const chipFor = (container: HTMLElement, soDocNo: string): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>("[title]")).filter((el) =>
      el.textContent?.includes(soDocNo),
    );

  /* Owner 2026-11-19 ("看到两个？"): beside MRP's order a raised-for chip read as the
     PO going to two orders. The raised-for SO is the SO Doc No. column; here it
     shows only when nothing else is assigned. */
  it("MRP's order assigned: the raised-for chip is not shown beside it (drill-down cell)", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: [floating], provenance: [bought] })]}
      />,
    );
    expect(chipFor(container, "SO-FLOT")).toHaveLength(1);
    expect(chipFor(container, "SO-PROV")).toHaveLength(0);
  });

  it("the paired per-SO sub-table shows MRP's order only", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({ assignedSos: [floating], deliveredDos: [], provenance: [bought] })]}
      />,
    );
    expect(screen.getByText("SO-FLOT")).toBeTruthy();
    expect(screen.queryByText("SO-PROV")).toBeNull();
    expect(screen.getAllByText(/DELIVERED|PENDING/)).toHaveLength(1);
  });

  it("the header AssignedSoCell shows MRP's order only", () => {
    const { container } = render(
      <AssignedSoCell assignments={[floating]} provenance={[bought]} />,
    );
    expect(chipFor(container, "SO-FLOT")).toHaveLength(1);
    expect(chipFor(container, "SO-PROV")).toHaveLength(0);
  });

  it("nothing else assigned: the raised-for chip still shows, in its own words", () => {
    const { container } = render(<AssignedSoCell assignments={[]} provenance={[bought]} />);
    const p = chipFor(container, "SO-PROV");
    expect(p).toHaveLength(1);
    expect(p[0].title).toContain("Bought for SO-PROV");
  });

  it("stored origin won: the slots are identical and NOTHING extra renders (dedupe by soDocNo)", () => {
    const stored = { soDocNo: "SO-SAME", deliveryDate: null, locked: true, source: "linked" as const };
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: [stored], provenance: [stored] })]}
      />,
    );
    expect(chipFor(container, "SO-SAME")).toHaveLength(1);
  });

  it("no provenance field (older backend): exactly today's rendering", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: [floating] })]}
      />,
    );
    expect(container.querySelectorAll("[title]")).toHaveLength(1);
    expect(container.querySelector('[title*="Bought for"]')).toBeNull();
  });

  it("provenance chips never flip to the no-stored-link wording even when the line's sourceLinked is false", () => {
    const { container } = render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        lines={[line({ assignedSos: [], sourceLinked: false, provenance: [bought] })]}
      />,
    );
    const p = chipFor(container, "SO-PROV");
    expect(p[0].title).toContain("Bought for SO-PROV");
    expect(p[0].title).not.toContain("no stored link");
  });
});

describe("Paired per-SO sub-table (2026-08-02 — one row per assigned SO)", () => {
  const assigned = [
    { soDocNo: "2990-SO-2606-021", deliveryDate: "2026-07-10", locked: true, source: "delivered" as const },
    { soDocNo: "2990-SO-2606-030", deliveryDate: "2026-09-15", locked: true, source: "linked" as const },
  ];
  const delivered = [
    { doNo: "2990-DO-2607-001", qty: 1, soDocNo: "2990-SO-2606-021" },
    { doNo: "2990-DO-2607-002", qty: 2, soDocNo: "2990-SO-2606-021" },
  ];

  it("pairs each delivered DO with ITS SO row and statuses the rest PENDING", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({ assignedSos: assigned, deliveredDos: delivered })]}
      />,
    );
    expect(screen.getByText("2990-SO-2606-021")).toBeTruthy();
    expect(screen.getByText("2990-SO-2606-030")).toBeTruthy();
    expect(screen.getByText("DELIVERED")).toBeTruthy();
    expect(screen.getByText("PENDING")).toBeTruthy();
    expect(screen.getByText(/x1/)).toBeTruthy();
    expect(screen.getByText(/x2/)).toBeTruthy();
  });

  it("keeps a delivered DO visible even when its SO is not among the assignments", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({
          assignedSos: [assigned[0]],
          deliveredDos: [
            { doNo: "2990-DO-2607-001", qty: 1, soDocNo: "2990-SO-2606-021" },
            { doNo: "2990-DO-2607-099", qty: 1, soDocNo: "2990-SO-2606-777" },
          ],
        })]}
      />,
    );
    expect(screen.getByText("2990-DO-2607-099")).toBeTruthy();
    expect(screen.getByText("2990-SO-2606-777")).toBeTruthy();
  });
});

describe("STOCK tag — no assignment means surplus stock, not missing data (2026-08-02)", () => {
  it("renders STOCK in the header cell when emptyMeans=stock", () => {
    render(<AssignedSoCell assignments={[]} emptyMeans="stock" />);
    expect(screen.getByText("STOCK")).toBeTruthy();
  });

  it("keeps the dash for sales surfaces (default)", () => {
    render(<AssignedSoCell assignments={[]} />);
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("STOCK")).toBeNull();
  });

  it("renders STOCK on an unassigned drill line (paired mode)", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({ assignedSos: [], deliveredDos: [] })]}
      />,
    );
    expect(screen.getByText("STOCK")).toBeTruthy();
  });
});

describe("Source PO chips render the stored doc number verbatim", () => {
  it("leaves both company namespaces exactly as stored", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showSourcePo
        lines={[line({ sourcePos: ["2990-PO-2606-003", "PO-2607-002"] })]}
      />,
    );
    expect(screen.getByText("2990-PO-2606-003")).toBeTruthy();
    expect(screen.getByText("PO-2607-002")).toBeTruthy();
    expect(screen.queryByText("2990-PO-2607-002")).toBeNull();
  });

  it("explains the prefix rather than changing it", () => {
    expect(sourcePoTitle("2990-PO-2606-003")).toContain("2990-");
    expect(sourcePoTitle("PO-2607-002")).toContain("base company");
  });
});

// ── Accessories do not list their orders on a purchase document ──────────────
//
// Owner, 2026-08-04, on a GRN line for NTYR MEMORY CONTOUR PILLOW that had grown
// eight SO/DO rows of its own: "因为我的枕头进 500 粒，然后分配的话，它整个的
// listing 会太长了 … 关于整个 accessories 它不需要显示出来，没关系的。不过，你的
// Stock Movement Control 那边一定要有这个".
//
// The list goes; the COUNTS stay. A blank assignment cell would read as "this
// stock is unassigned", and a document under-stating its own linkage is the
// ambiguity behind the duplicate-delivery incident (docs/unlinked-line-duplicate-coe.md).
describe("Accessory lines collapse their per-order list", () => {
  const eightOrders = Array.from({ length: 8 }, (_, i) => ({
    soDocNo: `2990-SO-2606-0${20 + i}`,
    deliveryDate: "2026-07-13",
    locked: true,
  }));
  const nineDos = Array.from({ length: 9 }, (_, i) => ({
    doNo: `2990-DO-2607-0${10 + i}`,
    qty: 2,
  }));

  const acc = (over = {}) =>
    line({ itemGroup: "accessory", code: "NTYR-PILLOW", assignedSos: eightOrders, deliveredDos: nineDos, ...over });

  it("shows counts instead of eight SO chips, on the paired purchase view", () => {
    render(
      <DocumentLinesExpansion isLoading={false}
        coverage="ready" showAssignment showDelivered lines={[acc()]} />,
    );
    expect(screen.getByText(/8 orders/)).toBeTruthy();
    expect(screen.getByText(/9 deliveries/)).toBeTruthy();
    expect(screen.queryByText("2990-SO-2606-020")).toBeNull();
    expect(screen.queryByText("2990-DO-2607-010")).toBeNull();
  });

  it("points at where the real trail lives", () => {
    render(
      <DocumentLinesExpansion isLoading={false}
        coverage="ready" showAssignment showDelivered lines={[acc()]} />,
    );
    expect(screen.getByText(/see Stock Movement/)).toBeTruthy();
  });

  it("singularises one order and one delivery", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[acc({ assignedSos: eightOrders.slice(0, 1), deliveredDos: nineDos.slice(0, 1) })]}
      />,
    );
    expect(screen.getByText(/1 order · 1 delivery/)).toBeTruthy();
  });

  it("leaves a NON-accessory line listing every order, unchanged", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[line({ itemGroup: "mattress", assignedSos: eightOrders.slice(0, 2), deliveredDos: nineDos.slice(0, 2) })]}
      />,
    );
    expect(screen.getByText("2990-SO-2606-020")).toBeTruthy();
    expect(screen.queryByText(/see Stock Movement/)).toBeNull();
  });

  it("matches the group case-insensitively", () => {
    render(
      <DocumentLinesExpansion isLoading={false}
        coverage="ready" showAssignment showDelivered lines={[acc({ itemGroup: "ACCESSORY" })]} />,
    );
    expect(screen.getByText(/8 orders/)).toBeTruthy();
  });

  it("an accessory with no assignment still reads as stock, not as a blank", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showAssignment
        showDelivered
        lines={[acc({ assignedSos: [], deliveredDos: [] })]}
      />,
    );
    expect(screen.queryByText(/see Stock Movement/)).toBeNull();
  });

  it("collapses on an assignment-only view too (no Delivered column)", () => {
    render(<DocumentLinesExpansion isLoading={false}
        coverage="ready" showAssignment lines={[acc()]} />);
    expect(screen.getByText(/8 orders/)).toBeTruthy();
    expect(screen.queryByText("2990-SO-2606-020")).toBeNull();
  });
});

describe("Committed batch — the hard-from-DO anchor (mig 0230, Decision 2026-08-06)", () => {

  it("renders the anchored solid chip with the hard-from-DO tooltip when present", () => {
    const { container } = render(<CommittedBatchCell poNo="2990-PO-2607-014" />);
    const chip = screen.getByText("2990-PO-2607-014") as HTMLElement;
    expect(chip).toBeTruthy();
    expect(chip.className).toContain("bg-surface-2");
    expect(chip.className).toContain("text-accent-ink");
    expect(chip.className).not.toContain("border-dashed");
    expect(container.textContent).not.toContain("~");
    expect(chip.title).toMatch(/committed/i);
    expect(chip.title).toMatch(/when the Delivery Order was created/i);
    expect(chip.title).toMatch(/hard from DO/);
    expect(chip.textContent).toBe("2990-PO-2607-014");
    expect(screen.getByText(/Committed PO/i)).toBeTruthy();
  });

  it("renders NOTHING when the line never committed (no dash clutter)", () => {
    const empty = render(<CommittedBatchCell poNo={null} />);
    expect(empty.container.firstChild).toBeNull();
    cleanup();
    const absent = render(<CommittedBatchCell />);
    expect(absent.container.firstChild).toBeNull();
  });
});

/* Owner rule 2026-11-10: a confirmed DO locks each line's PO and rack at the
   first ship. An older, unstamped DO still shows the worked-out answer, and the
   screen must say it is worked out so staff know which is locked. */
describe("Source PO: locked vs worked out", () => {
  it("tags a worked-out line and leaves a locked line untagged", () => {
    render(
      <DocumentLinesExpansion
        isLoading={false}
        coverage="ready"
        showSourcePo
        lines={[
          line({ code: "A", sourcePos: ["2990-PO-2610-044"], sourceState: "locked" }),
          line({ code: "B", sourcePos: ["2990-PO-2610-050"], sourceState: "worked_out" }),
        ]}
      />,
    );
    expect(screen.getAllByText("worked out")).toHaveLength(1);
  });
});

describe("Assigned SO where the goods are now (owner 2026-12-01)", () => {
  it("a split shows each order's units; a reserved chip says the goods are held for it", () => {
    render(
      <AssignedSoCell
        emptyMeans="stock"
        assignments={[
          { soDocNo: "SO-B", deliveryDate: null, locked: true, source: "delivered", qty: 1 },
          { soDocNo: "SO-C", deliveryDate: null, locked: true, source: "reserved", qty: 1 },
        ]}
      />,
    );
    expect(screen.getByText("SO-B").textContent).toBe("SO-B x1");
    expect(screen.getByText("SO-C").getAttribute("title")).toMatch(/^Stock held for this Sales Order/);
  });

  it("a single shipped order with one unit carries no x1 noise", () => {
    render(<AssignedSoCell assignments={[{ soDocNo: "SO-B", deliveryDate: null, locked: true, source: "delivered", qty: 1 }]} />);
    expect(screen.getByText("SO-B").textContent).toBe("SO-B");
    expect(assignmentTitle({ soDocNo: "SO-B", deliveryDate: null, locked: true, source: "delivered" })).toMatch(/^Delivered/);
  });
});
