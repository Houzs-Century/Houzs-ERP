/* Owner 2026-09-15, answering 「我加了新的role 但是title没有」 with option A: the
 * desktop member profile carries a Role picker beside Title, the control the
 * phone's member form and the classic edit panel already had. Pinned here: the
 * field names the member's role, a new role saves as role_id alone, an edit that
 * leaves the role alone never sends one, and a viewer who cannot manage members,
 * or has no role list, cannot change it. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Role, TeamMember } from "../../types";

const { get, patch, post, success, error, confirm, me } = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  confirm: vi.fn(),
  me: { value: { id: 7, permissions: ["*"], can_create_projects: false } as Record<string, unknown> },
}));

vi.mock("../../api/client", () => ({ api: { get, patch, post } }));
vi.mock("../../hooks/useToast", () => ({ useToast: () => ({ success, error }) }));
vi.mock("../../hooks/useDialog", () => ({ useDialog: () => ({ confirm, prompt: vi.fn() }) }));
vi.mock("./FullAccessGranterCard", () => ({ FullAccessGranterCard: () => null }));
vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ user: me.value }) }));

import { TeamMemberProfile } from "./TeamMemberProfile";
import { roleOptions } from "./teamShared";

const role = (id: number, name: string): Role => ({
  id,
  name,
  description: null,
  permissions: [],
  is_system: false,
  member_count: 0,
});

const ROLES: Role[] = [role(337, "PG WH Assistant"), role(328, "Position Preview"), role(1, "Super Admin")];

const MEMBER = {
  id: 151,
  email: "wh@example.test",
  name: "PG WH Assistant",
  status: "active",
  role_id: 328,
  role_name: "Position Preview",
  manager_id: null,
  manager_name: null,
  manager_email: null,
  department_id: null,
  department_name: null,
  department_color: null,
  division: null,
  position_id: null,
  position_name: null,
  brands: [],
  company_ids: [],
  invited_at: null,
  joined_at: null,
  last_login_at: "2026-09-14T09:00:00Z",
  created_at: "2026-09-14T08:57:52Z",
  profile_pic_r2_key: null,
  phone: null,
} satisfies TeamMember;

function mount(over: { canManage?: boolean; roles?: Role[] } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TeamMemberProfile
          member={MEMBER}
          members={[MEMBER]}
          departments={[]}
          positions={[]}
          roles={over.roles ?? ROLES}
          companies={[]}
          canManage={over.canManage ?? true}
          canImpersonate={false}
          onLoginAs={() => {}}
          onClose={() => {}}
          onChanged={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const roleField = () => screen.getByRole("combobox", { name: "Role" }) as HTMLInputElement;

function pickRole(label: string) {
  fireEvent.focus(roleField());
  fireEvent.change(roleField(), { target: { value: label } });
  const option = [...document.querySelectorAll("li")].find((li) => li.textContent === label);
  if (!option) throw new Error(`no Role option named ${label}`);
  fireEvent.mouseDown(option);
}

beforeEach(() => {
  me.value = { id: 7, permissions: ["*"], can_create_projects: false };
  get.mockReset();
  patch.mockReset().mockResolvedValue({ ok: true });
  post.mockReset().mockResolvedValue({ email_sent: true });
  success.mockReset();
  error.mockReset();
  confirm.mockReset().mockResolvedValue(true);
});

describe("TeamMemberProfile — Role", () => {
  test("names the member's current role", () => {
    mount();
    expect(roleField().value).toBe("Position Preview");
    expect(roleField().disabled).toBe(false);
  });

  test("a role made in Roles & Permissions can be picked, and saves as role_id alone", async () => {
    mount();
    pickRole("PG WH Assistant");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { role_id: 337 });
    expect(success).toHaveBeenCalledWith("Assignment saved");
  });

  test("an edit that leaves the role alone does not send one", async () => {
    mount();
    fireEvent.change(screen.getByPlaceholderText("e.g. Driver Fleet"), { target: { value: "Penang" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { division: "Penang" });
  });

  test("a viewer who cannot manage members sees the role but cannot change it", () => {
    mount({ canManage: false });
    expect(roleField().value).toBe("Position Preview");
    expect(roleField().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("with no role list the field still names the member's role, locked", () => {
    mount({ roles: [] });
    expect(roleField().value).toBe("Position Preview");
    expect(roleField().disabled).toBe(true);
  });
});

describe("TeamMemberProfile — Account access", () => {
  const pwField = () =>
    screen.getByPlaceholderText("New password (min 12 characters)") as HTMLInputElement;

  test("an admin sets a new password, which PATCHes the password alone", async () => {
    mount();
    fireEvent.change(pwField(), { target: { value: "brand-new-pass-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { password: "brand-new-pass-123" });
    expect(success).toHaveBeenCalledWith("New password set");
  });

  test("the Set password button stays disabled until the password is long enough", () => {
    mount();
    const btn = screen.getByRole("button", { name: "Set password" }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(pwField(), { target: { value: "short" } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(pwField(), { target: { value: "twelve-chars-long" } });
    expect(btn.disabled).toBe(false);
  });

  test("Send reset link posts to the reset endpoint and never surfaces the link", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/api/users/151/reset-password");
    expect(success).toHaveBeenCalledWith(expect.stringContaining("Reset link emailed"));
  });

  test("Require password change posts to the member and reports the sessions it ended", async () => {
    post.mockResolvedValueOnce({ ok: true, sessions_ended: 2 });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Require password change" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/users/151/require-password-change"));
    await waitFor(() => expect(success).toHaveBeenCalledWith(expect.stringContaining("2 sessions ended")));
  });

  test("a viewer who cannot manage members has no account-access controls", () => {
    mount({ canManage: false });
    expect(screen.queryByRole("button", { name: "Set password" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send reset link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Require password change" })).toBeNull();
  });
});

describe("TeamMemberProfile — Name", () => {
  const nameField = () => screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;

  test("the name is editable and saves trimmed, as name alone", async () => {
    mount();
    expect(nameField().value).toBe("PG WH Assistant");
    fireEvent.change(nameField(), { target: { value: "  Shamsul Fiqri  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { name: "Shamsul Fiqri" });
  });

  test("an edit that leaves the name alone does not send one", async () => {
    mount();
    fireEvent.change(screen.getByPlaceholderText("e.g. Driver Fleet"), { target: { value: "Penang" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { division: "Penang" });
  });

  test("a viewer who cannot manage members sees the name read-only, not an input", () => {
    mount({ canManage: false });
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(screen.getAllByText("PG WH Assistant").length).toBeGreaterThan(0);
  });
});

describe("roleOptions", () => {
  test("lists the roles by name", () => {
    expect(roleOptions(ROLES, { id: 328, name: "Position Preview" }).map((o) => o.label)).toEqual([
      "PG WH Assistant",
      "Position Preview",
      "Super Admin",
    ]);
  });

  test("keeps the member's own role when the list lacks it, once", () => {
    const opts = roleOptions([role(1, "Super Admin")], { id: 328, name: "Position Preview" });
    expect(opts).toEqual([
      { value: "328", label: "Position Preview" },
      { value: "1", label: "Super Admin" },
    ]);
    expect(roleOptions(ROLES, { id: 328, name: "Position Preview" }).filter((o) => o.value === "328")).toHaveLength(1);
  });

  test("with no current role, only the list", () => {
    expect(roleOptions([], null)).toEqual([]);
  });
});

/* Owner 2026-12-10: who may open a project is a tick per member, and only
   someone ticked who manages members may change it, never on their own
   account (the server refuses the same, routes/users.ts PATCH /:id). */
describe("TeamMemberProfile — Can open projects", () => {
  const tick = () => screen.getByRole("checkbox", { name: "Can open projects" }) as HTMLInputElement;

  test("someone ticked who manages members may tick another member, and it saves alone", async () => {
    me.value = { id: 7, permissions: ["*"], can_create_projects: true };
    mount();
    expect(tick().checked).toBe(false);
    expect(tick().disabled).toBe(false);
    fireEvent.click(tick());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { can_create_projects: true });
  });

  test("a full admin without the tick sees it locked, and an edit never sends it", async () => {
    mount();
    expect(tick().disabled).toBe(true);
    expect(screen.getByText("Only someone who can open projects may change this.")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("e.g. Driver Fleet"), { target: { value: "Penang" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { division: "Penang" });
  });

  test("locked on your own account, even when ticked", () => {
    me.value = { id: 151, permissions: ["*"], can_create_projects: true };
    mount();
    expect(tick().disabled).toBe(true);
    expect(screen.getByText("Nobody can change this on their own account.")).toBeTruthy();
  });

  test("locked for a ticked viewer who cannot manage members", () => {
    me.value = { id: 7, permissions: [], can_create_projects: true };
    mount({ canManage: false });
    expect(tick().disabled).toBe(true);
  });
});

describe("TeamMemberProfile — See and edit every salesperson's orders", () => {
  const tick = () => screen.getByRole("checkbox", { name: "See and edit every salesperson's orders" }) as HTMLInputElement;

  test("an admin who manages members may tick it, and it saves alone", async () => {
    mount();
    expect(tick().checked).toBe(false);
    fireEvent.click(tick());
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("/api/users/151", { can_view_other_sales: true });
  });

  test("locked for a viewer who cannot manage members", () => {
    mount({ canManage: false });
    expect(tick().disabled).toBe(true);
  });
});
