import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamMailboxesV2 } from "./TeamMailboxesV2";

const { reload } = vi.hoisted(() => ({ reload: vi.fn() }));

const address = {
  id: "addr-ops",
  address: "ops@example.test",
  label: "Operations",
  active: true,
  assignedUserId: null,
  assignedUserName: null,
  departmentId: null,
  assignedDept: null,
};

vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock("../../hooks/useBranding", () => ({ useBranding: () => ({ email: "ops@example.test" }) }));
vi.mock("../../api/client", () => ({ api: { get: vi.fn(), post: vi.fn(), del: vi.fn() } }));
vi.mock("../MailCenter/mail-actions", () => ({
  fetchAddresses: vi.fn(),
  patchAddress: vi.fn(),
  createAddress: vi.fn(),
}));
vi.mock("./MailClaimRequests", () => ({ MailClaimRequests: () => null }));
vi.mock("./MailHostPending", () => ({ MailHostPending: () => null }));
vi.mock("./MailHostRemove", () => ({ MailHostRemove: () => null }));
vi.mock("./MailboxAliases", () => ({
  MailboxAliases: (p: { mailbox: string }) => <div data-testid="alias-editor">aliases for {p.mailbox}</div>,
}));
vi.mock("../../hooks/useQuery", () => ({
  useQuery: (key: unknown) => {
    if (typeof key === "string" && key.includes("addresses"))
      return { data: [address], loading: false, error: null, reload };
    if (key === "/api/users") return { data: { users: [] }, loading: false, error: null, reload };
    if (key === "/api/departments") return { data: { departments: [] }, loading: false, error: null, reload };
    return { data: null, loading: false, error: null, reload };
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the live Mailboxes tab", () => {
  it("opens the alias editor from a mailbox's Manage panel", async () => {
    render(
      <MemoryRouter>
        <TeamMailboxesV2 />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("alias-editor")).toBeNull();
    fireEvent.click(screen.getByText("Manage"));
    await waitFor(() => expect(screen.getByTestId("alias-editor")).toBeTruthy());
    expect(screen.getByText("aliases for ops@example.test")).toBeTruthy();
  });
});
