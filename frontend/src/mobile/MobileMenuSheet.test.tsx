import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MobileMenuSheet } from "./MobileMenuSheet";

const groups = [{ group: "Finance", items: [{ to: "/a", label: "Ledger" }, { to: "/b", label: "Bank Recon" }] }];

describe("MobileMenuSheet", () => {
  it("keeps one height while searching, and opens what was found", () => {
    const onOpen = vi.fn();
    const { container } = render(<MobileMenuSheet groups={groups} onOpen={onOpen} onClose={vi.fn()} />);
    const sheet = container.querySelector<HTMLElement>(".sheet")!;
    const before = sheet.style.height;
    fireEvent.change(screen.getByLabelText("Find a page"), { target: { value: "bank" } });
    expect(before).toBe("88%");
    expect(sheet.style.height).toBe(before);
    expect(screen.queryByText("Ledger")).toBeNull();
    fireEvent.click(screen.getByText("Bank Recon"));
    expect(onOpen).toHaveBeenCalledWith("/b", "Bank Recon", undefined);
  });
});
