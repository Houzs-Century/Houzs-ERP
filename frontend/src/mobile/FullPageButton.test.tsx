import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { STAFF_ROUTE_PATTERNS } from "../routing/routeManifest";
import { computerAddress } from "./computerAddress";
import { FullPageButton, FullPageContext } from "./FullPageButton";

const lists = { "mfg-purchase-orders": "/scm/purchase-orders", products: "/scm/products", "consignment-orders": "/scm/consignment-orders" };

function isAPage(address: string) {
  const path = address.split("?")[0]!;
  return STAFF_ROUTE_PATTERNS.some((pattern) =>
    new RegExp(`^${pattern.replace(/:[A-Za-z]+/g, "[^/]+")}$`).test(path));
}

describe("computerAddress", () => {
  it("opens the same record where the computer has a page for it, else the list", () => {
    expect(computerAddress({ t: "module", key: "mfg-purchase-orders" }, lists)).toBe("/scm/purchase-orders");
    expect(computerAddress({ t: "pms", projectId: 7 }, lists)).toBe("/projects/7");
    expect(computerAddress({ t: "service", opened: { id: 4 } }, lists)).toBe("/assr/4");
    expect(computerAddress({ t: "module-detail", key: "mfg-purchase-orders", row: { id: "a1" } }, lists)).toBe("/scm/purchase-orders/a1");
    expect(computerAddress({ t: "module-detail", key: "consignment-orders", row: { id: "a1", doc_no: "CO-1" } }, lists)).toBe("/scm/consignment-orders/CO-1");
    expect(computerAddress({ t: "module-detail", key: "products", row: { id: "a1" } }, lists)).toBe("/scm/products");
    expect(computerAddress({ t: "module-detail", key: "members", row: { id: 3 } }, lists)).toBe("/team?tab=members");
    expect(computerAddress({ t: "service", opened: { id: 7 } }, lists)).toBe("/assr/7");
    expect(computerAddress({ t: "tab" }, lists)).toBeNull();
  });

  it("only ever names a page the computer has", () => {
    const screens = ["amendments", "po-amendments", "driver-problems", "racks", "dead-stock", "fair-report", "delivery-planning", "pms", "mail", "roles", "announcements", "service"]
      .map((t) => computerAddress({ t }, lists)!);
    screens.push(computerAddress({ t: "po-amendment-detail", id: "1" }, lists)!, computerAddress({ t: "ds-detail", dsNo: "DS1" }, lists)!);
    expect(screens.filter((address) => !isAPage(address))).toEqual([]);
  });
});

describe("FullPageButton", () => {
  it("opens the screen's page, or the one it was given", () => {
    const open = vi.fn();
    render(<FullPageContext.Provider value={{ to: "/assr", open }}><FullPageButton /></FullPageContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Full page" }));
    expect(open).toHaveBeenCalledWith("/assr");
  });

  it("is not drawn where there is nothing to open", () => {
    const { container } = render(<FullPageButton />);
    expect(container.innerHTML).toBe("");
  });
});
