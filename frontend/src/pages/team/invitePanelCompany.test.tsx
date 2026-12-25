import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import type { Role } from "../../types";

const { post } = vi.hoisted(() => ({ post: vi.fn(() => Promise.resolve({ ok: true })) }));
vi.mock("../../api/client", () => ({
  api: { get: vi.fn(() => Promise.resolve({})), post, patch: vi.fn(), del: vi.fn() },
  tokenStore: { set: vi.fn(), get: vi.fn(), clear: vi.fn() },
}));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

import { InvitePanel } from "../Team";

const COMPANIES = [
  { id: 1, code: "HOUZS", name: "Houzs Century" },
  { id: 2, code: "2990", name: "2990" },
];

afterEach(() => {
  cleanup();
  post.mockClear();
});

test.each([
  ["an inviter with one company sends none, so the server uses theirs", [COMPANIES[1]], undefined],
  ["an inviter with two sends the one shown as picked", COMPANIES, [1]],
])("%s", async (_what, companies, sent) => {
  const none = () => {};
  render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter>
      <InvitePanel open onClose={none} roles={[{ id: 3, name: "Sales" } as Role]} departments={[]} positions={[]} members={[]}
        companies={companies} multiCompany={companies.length > 1} onInvited={none} />
    </MemoryRouter></QueryClientProvider>,
  );
  fireEvent.change(document.querySelector('input[type="email"]')!, { target: { value: "zz@new.test" } });
  for (const s of document.querySelectorAll("select")) if ([...s.options].some((o) => o.value === "3")) fireEvent.change(s, { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Issue Invitation" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/api/users/invite", expect.objectContaining({ email: "zz@new.test" })));
  expect((post.mock.calls[0] as unknown as [string, { company_ids?: number[] }])[1].company_ids).toEqual(sent);
});
