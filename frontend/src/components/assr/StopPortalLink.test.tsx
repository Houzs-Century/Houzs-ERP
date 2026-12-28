import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ can: vi.fn(), confirm: vi.fn(), del: vi.fn() }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ can: mocks.can }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: mocks.confirm }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../api/client", () => ({ api: { del: mocks.del } }));

import { StopPortalLink } from "./StopPortalLink";

afterEach(() => { cleanup(); vi.resetAllMocks(); });

const press = async () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop this link" })); });

describe("Stop this link", () => {
  it("asks first, then stops the customer or the supplier link", async () => {
    mocks.can.mockReturnValue(true);
    mocks.confirm.mockResolvedValue(true);
    const stopped = vi.fn();
    render(<StopPortalLink caseId={7} kind="customer" onStopped={stopped} />);
    await press();
    expect(mocks.del).toHaveBeenLastCalledWith("/api/assr/7/track-link");
    expect(stopped).toHaveBeenCalled();
    cleanup();
    render(<StopPortalLink caseId={7} kind="supplier" onStopped={stopped} />);
    await press();
    expect(mocks.del).toHaveBeenLastCalledWith("/api/assr/7/supplier-link");
  });

  it("does nothing when the person says no", async () => {
    mocks.can.mockReturnValue(true);
    mocks.confirm.mockResolvedValue(false);
    render(<StopPortalLink caseId={7} kind="customer" onStopped={vi.fn()} />);
    await press();
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("is not offered to a person who cannot edit service cases", () => {
    mocks.can.mockImplementation((p: string) => p !== "service_cases.write");
    render(<StopPortalLink caseId={7} kind="customer" onStopped={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
