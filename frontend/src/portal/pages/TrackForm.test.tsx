import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
vi.mock("../portalApi", () => ({ portalApi: { post: (...a: unknown[]) => post(...a) } }));

import { TrackForm } from "./TrackForm";

const STORED = "ASSR/2604-999";

beforeEach(() => {
  post.mockReset();
  post.mockImplementation(async (_path: string, _token: null, body: { assr_no: string }) => {
    if (body.assr_no !== STORED) throw new Error("No matching case. Check the case number and phone.");
    return { token: "zztest", assr_no: STORED };
  });
});
afterEach(cleanup);

function lookUp(caseNo: string) {
  render(
    <MemoryRouter initialEntries={["/track"]}>
      <Routes>
        <Route path="/track" element={<TrackForm />} />
        <Route path="/portal/case/:token" element={<div>Case page</div>} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.change(screen.getByPlaceholderText("ASSR/2604-001"), { target: { value: caseNo } });
  fireEvent.change(screen.getByPlaceholderText("012-345 6789"), { target: { value: " 012-345 6789 " } });
  fireEvent.click(screen.getByRole("button", { name: "View my case" }));
}

describe("TrackForm sends the case number the way the box shows it", () => {
  it.each(["assr/2604-999", "Assr/2604-999", "ASSR/2604-999", "  assr/2604-999 "])("%s opens the case", async (typed) => {
    lookUp(typed);
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/api/track", null, { assr_no: STORED, phone: "012-345 6789" });
    expect(await screen.findByText("Case page")).toBeTruthy();
  });

  it("still says so when the case does not exist", async () => {
    lookUp("assr/2604-998");
    expect(await screen.findByText("No matching case. Check the case number and phone.")).toBeTruthy();
    expect(screen.queryByText("Case page")).toBeNull();
  });
});
