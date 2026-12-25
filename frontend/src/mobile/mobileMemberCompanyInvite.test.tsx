import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock("../api/client", () => ({
  api: { get: apiGet, post: apiPost, patch: vi.fn(), del: vi.fn(), put: vi.fn() },
}));

import { MobileModuleForm } from "./MobileModuleForm";
import { FORM_MEMBERS } from "./MobileModuleList";

afterEach(cleanup);

describe("inviting from the phone", () => {
  it("sends the chosen company and shows the link when the email did not go", async () => {
    apiGet.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/api/companies"
          ? { companies: [{ id: 1, code: "HOUZS", name: "Houzs" }, { id: 2, code: "2990", name: "2990" }], activeCompanyCode: "2990" }
          : { roles: [{ id: 3, name: "Staff" }] },
      ),
    );
    apiPost.mockResolvedValue({ email: "a@example.test", email_sent: false, invite_url: "https://erp.example.test/invite/x" });
    const onSaved = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MobileModuleForm schema={FORM_MEMBERS} mode="new" onBack={vi.fn()} onSaved={onSaved} />
      </QueryClientProvider>,
    );

    await screen.findByRole("option", { name: "Staff" });
    expect(await screen.findByRole("button", { name: "2990", pressed: true })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("member@example.com"), { target: { value: "a@example.test" } });
    fireEvent.change(screen.getAllByRole("combobox")[0]!, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Member" }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/users/invite", expect.objectContaining({ company_ids: [2] })));
    expect(await screen.findByDisplayValue("https://erp.example.test/invite/x")).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
