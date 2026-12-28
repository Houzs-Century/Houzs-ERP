import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), postForm: vi.fn(), del: vi.fn(), fetchBlobUrl: vi.fn() }));
vi.mock("../api/client", () => ({ api }));

import { DialogProvider } from "../hooks/useDialog";
import { OvertimeBody } from "./MobileOvertime";

const claim = { id: 3, workDate: "2026-12-01", startMin: 1080, endMin: 1200, note: "ZZTEST", status: "PENDING", rejectReason: null, employeeName: "ZZTEST Worker", empNo: "ZZ1" };

beforeEach(() => {
  api.get.mockImplementation(async () => ({ canConfirm: true, mine: [], pending: [claim] }));
  api.post.mockReset();
});
afterEach(cleanup);

const show = async () => {
  render(
    <DialogProvider>
      <QueryClientProvider client={new QueryClient()}><OvertimeBody /></QueryClientProvider>
    </DialogProvider>,
  );
  return { confirm: await screen.findByRole("button", { name: "Confirm" }), reject: screen.getByRole("button", { name: "Reject" }) };
};

describe("approving a request", () => {
  it("sends once however often it is tapped, and both buttons wait", async () => {
    let finish = () => {};
    api.post.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { confirm, reject } = await show();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(reject);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect((reject as HTMLButtonElement).disabled).toBe(true);
    expect(confirm.textContent).toBe("Working...");
    finish();
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  });

  it("rejects only after a reason is typed, and sends it", async () => {
    api.post.mockResolvedValue({});
    const { reject } = await show();
    fireEvent.click(reject);
    const box = await screen.findByPlaceholderText("Reason");
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "Not agreed beforehand" } });
    const buttons = screen.getAllByRole("button", { name: "Reject" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/attendance/ot/3/review", { decision: "reject", reason: "Not agreed beforehand" }));
  });

  it("sends nothing when the question is closed", async () => {
    const { reject } = await show();
    fireEvent.click(reject);
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByPlaceholderText("Reason")).toBeNull());
    expect(api.post).not.toHaveBeenCalled();
  });
});
