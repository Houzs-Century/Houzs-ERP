import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, test } from "vitest";
import { LorrySection } from "./LogisticDailySection";
import { LogisticLorryDrawer } from "./LogisticLorryDrawer";
import { watchItems } from "../overview/ManagementWatch";

const lorry = { lorry: "WXX 1", internal: true, daysOut: 1, fairTrips: 0, stockTrips: 0, usedDays: 1, trips: 1, otherTrips: 0, doOrders: 1, serviceOrders: 0, workingDays: 6, downDays: 0, occupancyPct: 17, orders: 1 };
const section = (showMoney: boolean) => render(<MemoryRouter><LorrySection showMoney={showMoney} lorries={[{ ...lorry, amountSen: 123400, perDayOutSen: 123400 }]} days={[]} recorded={1} total={1} region={null} day={null} onLorry={() => {}} /></MemoryRouter>);

describe("money left off for an own-deliveries reader", () => {
  test("the lorry table has no revenue column", () => {
    section(false);
    expect(screen.queryByText("Revenue")).toBeNull();
    expect(document.body.textContent).not.toContain("RM");
  });

  test("and keeps it for everyone else", () => {
    section(true);
    expect(document.body.textContent).toContain("RM 1,234.00");
  });

  test("a lorry's day heading carries no total, and an own delivery keeps its amount", () => {
    render(<LogisticLorryDrawer showMoney={false} plate="WXX 1" subtitle="" onClose={() => {}} rows={[{ key: "a", date: "2026-11-02", type: "Delivery", ref: "DO-1", customer: "Amy", region: "KL", amountSen: 5000, onOpen: null }]} />);
    expect(document.body.textContent).toContain("1 job");
    expect(document.body.textContent).not.toMatch(/1 job · RM/);
    expect(document.body.textContent).toContain("RM 50.00");
  });

  test("the watch list names the gap without an amount", () => {
    const items = watchItems({ logistic: { doNotClosed: { count: 2, over30: 0 }, deliveredOwingOver30: { count: 1, oldestDays: 40 }, doNoCost: { count: 3 } } as unknown as Parameters<typeof watchItems>[0]["logistic"], procurement: null, service: null, projectGaps: null });
    expect(items.map((i) => i.figure).join(" ")).not.toContain("RM");
    expect(items).toHaveLength(3);
  });
});
