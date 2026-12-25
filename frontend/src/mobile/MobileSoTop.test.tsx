import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SoTopCard, whatsappNumber } from "./MobileSoTop";

const src = readFileSync(resolve(__dirname, "MobileSODetail.tsx"), "utf8");

describe("the phone's Sales Order", () => {
  it("reads delivery and balance, then items, payments, address, More, and history last", () => {
    const at = [
      "<SoTopCard",
      '<span className="card-t">Line items</span>',
      '<span className="card-t">Payments</span>',
      '<span className="card-t">Delivery address</span>',
      "data-so-more",
      "<HistoryCard docNo={docNo} />",
    ].map((mark) => src.indexOf(mark));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it("never tells staff to go to a computer for the purchase order", () => {
    expect(src).not.toMatch(/on desktop to download/);
  });

  it("offers payment, a call and WhatsApp beside the date and the balance", () => {
    render(<SoTopCard delivery="11 Jan 2027" late={false} total="RM 10.00" paid="RM 4.00" balance="RM 6.00" phone="012-345 6789" onAddPayment={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add payment" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Call" }).getAttribute("href")).toBe("tel:0123456789");
    expect(screen.getByRole("link", { name: "WhatsApp" }).getAttribute("href")).toBe("https://wa.me/60123456789");
    expect(screen.getByText("RM 6.00")).toBeTruthy();
  });

  it("offers no payment where none may be taken, and no call without a number", () => {
    render(<SoTopCard delivery="" late={false} total="RM 1.00" paid="RM 0.00" balance="RM 1.00" phone="" onAddPayment={null} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("No date yet")).toBeTruthy();
    expect(whatsappNumber("123")).toBeNull();
  });
});
