import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../App", () => ({ StaffRoutes: () => <div>the computer page</div> }));
vi.mock("../components/PullToRefresh", () => ({
  PullToRefresh: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PullToRefreshGuardProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

import { MobileStaffPage } from "./MobileStaffPage";

describe("MobileStaffPage", () => {
  it("frames the computer page under its menu name with a way back", () => {
    const onBack = vi.fn();
    render(<MobileStaffPage title="MRP" onBack={onBack} />);
    expect(screen.getByText("the computer page")).toBeTruthy();
    expect(screen.getByText("MRP")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
