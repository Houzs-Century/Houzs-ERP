import { pinNotice } from "../../lib/cashierPin";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { LogIn, KeyRound, Mail, Eye, EyeOff, ShieldOff } from "lucide-react";
import { api } from "../../api/client";
import {
  requirePasswordChange,
  requirePasswordChangeConfirmText,
  requirePasswordChangeDoneText,
} from "../../lib/requirePasswordChange";
import { emailProblemText, invitationSentText, type SentInvitation } from "../../lib/invitations";
import { InvitationCard } from "./InvitationCard";
import { WrappingNameInput } from "./WrappingNameInput";
import { PhoneInput } from "../../vendor/scm/components/PhoneInput";
import { resetTwoStep, resetTwoStepConfirmText, resetTwoStepDoneText } from "../../lib/resetTwoStep";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { useDialog } from "../../hooks/useDialog";
import { useBoothCashierNotice } from "../../hooks/useBoothCashierNotice";
import { relativeTime, cn } from "../../lib/utils";
import { fmtDate } from "../../../../shared/src/vendor/shared/format";
import { formatPhone } from "../../../../shared/src/vendor/shared/phone";
import { ResizableDrawer } from "../../components/ResizableDrawer";
import { Badge } from "../../components/Badge";
import { Avatar } from "../../components/Avatar";
import { Button } from "../../components/Button";
import { SearchableSelect } from "../../vendor/scm/components/SearchableSelect";
import { managerOptions } from "./orgChartPickers";
import { PosPinCard } from "./PosPinCard";
import { FieldPinCard } from "./FieldPinCard";
import { FullAccessGranterCard } from "./FullAccessGranterCard";
import { showsPosPinCard } from "./posPinEligibility";
import type { TeamMember, Department, Position, Role } from "../../types";
import { empCode, statusBadgeProps, divisionOf, roleOptions, Eyebrow, SegmentedTabs, FIELD_SELECT_CLS } from "./teamShared";
import { isExternalPosition, EXTERNAL_POSITION_MESSAGE } from "../../lib/externalPosition";
import { useAuth } from "../../auth/AuthContext";
import { canChangeProjectCreators } from "../../auth/salesAccess";


type ProfileTab = "details" | "permissions" | "activity";

type CompanyOpt = { id: number; code: string; name: string };

type ActivityRow = {
  id: number;
  created_at: string;
  actor_email: string | null;
  action: string;
  summary: string | null;
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11.5px] text-ink-muted">{label}</div>
      <div className="mt-1">{children}</div>
    </div>
  );
}

export function TeamMemberProfile({
  member,
  members,
  departments,
  positions,
  roles,
  companies,
  canManage,
  canImpersonate,
  onLoginAs,
  onClose,
  onChanged,
}: {
  member: TeamMember;
  members: TeamMember[];
  departments: Department[];
  positions: Position[];
  roles: Role[];
  companies: CompanyOpt[];
  canManage: boolean;
  canImpersonate: boolean;
  onLoginAs: (u: TeamMember) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const dialog = useDialog();
  const boothNotice = useBoothCashierNotice();
  const { user: me } = useAuth();
  const mayTickProjects = canChangeProjectCreators(me, canManage, member.id);
  const [tab, setTab] = useState<ProfileTab>("details");
  const [saving, setSaving] = useState(false);

  const [newPw, setNewPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [pwBusy, setPwBusy] = useState<null | "set" | "link" | "require" | "twostep">(null);

  const [draft, setDraft] = useState(() => ({
    name: member.name ?? "",
    email: member.email,
    phone: member.phone ?? "",
    department_id: member.department_id,
    division: divisionOf(member) ?? "",
    position_id: member.position_id,
    role_id: member.role_id,
    manager_id: member.manager_id,
    company_ids: member.company_ids ?? [],
    can_create_projects: member.can_create_projects === true,
    can_view_other_sales: member.can_view_other_sales === true,
  }));

  const dirty =
    (draft.name.trim() || null) !== (member.name?.trim() || null) ||
    draft.email.trim().toLowerCase() !== member.email.toLowerCase() ||
    draft.phone !== (member.phone ?? "") ||
    draft.department_id !== member.department_id ||
    (draft.division.trim() || null) !== divisionOf(member) ||
    draft.position_id !== member.position_id ||
    draft.role_id !== member.role_id ||
    draft.manager_id !== member.manager_id ||
    draft.can_create_projects !== (member.can_create_projects === true) ||
    draft.can_view_other_sales !== (member.can_view_other_sales === true) ||
    JSON.stringify([...draft.company_ids].sort()) !==
      JSON.stringify([...(member.company_ids ?? [])].sort());

  const multiCompany = companies.length > 1;
  const role = roles.find((r) => r.id === member.role_id) ?? null;
  const status = statusBadgeProps(member.status, member.invite_expired ?? null);

  const draftPositionSlug =
    positions.find((p) => p.id === draft.position_id)?.slug ?? null;
  const savedPositionSlug =
    positions.find((p) => p.id === member.position_id)?.slug ?? null;
  const showPosPin = showsPosPinCard({
    companyIds: draft.company_ids,
    companies,
    positionSlug: draftPositionSlug,
  });
  const posPinSaved = showsPosPinCard({
    companyIds: member.company_ids ?? [],
    companies,
    positionSlug: savedPositionSlug,
  });
  const [pinPrompt, setPinPrompt] = useState(false);

  const deptPositions = useMemo(
    () =>
      positions.filter(
        (p) =>
          p.active &&
          (p.department_id == null || p.department_id === draft.department_id),
      ),
    [positions, draft.department_id],
  );

  const divisionSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const m of members) {
      if (m.department_id !== draft.department_id) continue;
      const d = divisionOf(m);
      if (d) set.add(d);
    }
    return [...set].sort();
  }, [members, draft.department_id]);

  const activity = useQuery<{ activity: ActivityRow[]; own_only?: boolean }>(
    `/api/users/${member.id}/activity`,
    () => api.get(`/api/users/${member.id}/activity`),
    [member.id],
    { enabled: tab === "activity" },
  );

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const patch: Record<string, unknown> = {};
      if ((draft.name.trim() || null) !== (member.name?.trim() || null))
        patch.name = draft.name.trim() || null;
      if (draft.email.trim().toLowerCase() !== member.email.toLowerCase())
        patch.email = draft.email.trim().toLowerCase();
      if (draft.phone !== (member.phone ?? "")) patch.phone = draft.phone || null;
      if (draft.department_id !== member.department_id)
        patch.department_id = draft.department_id;
      if ((draft.division.trim() || null) !== divisionOf(member))
        patch.division = draft.division.trim() || null;
      if (draft.position_id !== member.position_id) patch.position_id = draft.position_id;
      if (draft.role_id !== member.role_id) patch.role_id = draft.role_id;
      if (draft.manager_id !== member.manager_id) patch.manager_id = draft.manager_id;
      if (draft.can_create_projects !== (member.can_create_projects === true))
        patch.can_create_projects = draft.can_create_projects;
      if (draft.can_view_other_sales !== (member.can_view_other_sales === true))
        patch.can_view_other_sales = draft.can_view_other_sales;
      if (
        JSON.stringify([...draft.company_ids].sort()) !==
        JSON.stringify([...(member.company_ids ?? [])].sort())
      )
        patch.company_ids = draft.company_ids;
      const res = await api.patch<{ invitation?: SentInvitation }>(`/api/users/${member.id}`, patch);
      toast.success(res.invitation ? `Saved. ${invitationSentText(res.invitation)}` : "Assignment saved");
      if (showPosPin && !posPinSaved) setPinPrompt(true);
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save changes");
    } finally {
      setSaving(false);
    }
  }

  async function setNewPassword() {
    const pw = newPw.trim();
    if (pw.length < 12) {
      toast.error("Password must be at least 12 characters");
      return;
    }
    if (
      !(await dialog.confirm(
        `Set a new password for ${member.name || member.email}?\n\nThey are signed out on every device and sign in with their email and this password. It is NOT emailed — tell it to them directly.`,
      ))
    )
      return;
    setPwBusy("set");
    try {
      const res = await api.patch(`/api/users/${member.id}`, { password: pw });
      const note = pinNotice(res);
      toast.success(note ? `New password set.${note}` : "New password set");
      setNewPw("");
      setShowPw(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not set the password");
    } finally {
      setPwBusy(null);
    }
  }

  async function sendResetLink() {
    if (
      !(await dialog.confirm(
        `Email a password reset link to ${member.email}?\n\nNothing changes until they click it — their current password and sessions keep working. The link expires in 1 hour.`,
      ))
    )
      return;
    setPwBusy("link");
    try {
      const res = await api.post<{ email_sent?: boolean; email_problem?: string | null }>(
        `/api/users/${member.id}/reset-password`,
      );
      if (res.email_sent) {
        toast.success(`Reset link emailed to ${member.email} — expires in 1 hour`);
      } else {
        toast.error(
          `${emailProblemText(res)} Nothing was changed. You can set a new password for them above.`,
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the reset link");
    } finally {
      setPwBusy(null);
    }
  }

  async function requireNewPassword() {
    if (!(await dialog.confirm(requirePasswordChangeConfirmText(member.email)))) return;
    setPwBusy("require");
    try {
      const ended = await requirePasswordChange(member.id);
      toast.success(requirePasswordChangeDoneText(member.email, ended));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not require a password change");
    } finally {
      setPwBusy(null);
    }
  }

  async function resetTwoStepSignIn() {
    if (!(await dialog.confirm(resetTwoStepConfirmText(member.email)))) return;
    setPwBusy("twostep");
    try {
      await resetTwoStep(member.id);
      toast.success(resetTwoStepDoneText(member.email));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not reset two-step sign-in");
    } finally {
      setPwBusy(null);
    }
  }

  async function toggleStatus() {
    if (member.status === "disabled") {
      if (!(await dialog.confirm(`Re-enable ${member.name || member.email}?`))) return;
      try {
        const res = await api.patch<{ invitation?: SentInvitation }>(`/api/users/${member.id}`, { status: "active" });
        toast.success(res.invitation ? invitationSentText(res.invitation) : "Account re-enabled");
        onChanged();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not enable the account");
      }
      return;
    }
    const reason = await dialog.prompt({
      title: "Disable account",
      message: `Disable ${member.name || member.email}? They lose access immediately; the account can be re-enabled later.`,
      confirmLabel: "Disable",
      tone: "danger",
    });
    if (reason === null) return;
    try {
      const res = await api.patch(`/api/users/${member.id}`, {
        status: "disabled",
        status_reason: reason.trim() || null,
      });
      toast.success("Account disabled");
      onChanged();
      await boothNotice(res);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not disable the account");
    }
  }

  async function attemptClose() {
    if (dirty && !(await dialog.confirm("Discard unsaved assignment changes?"))) return;
    onClose();
  }

  return (
    <ResizableDrawer
      onClose={attemptClose}
      storageKey="team:profile-drawer"
      defaultWidth={920}
      minWidth={560}
      maxWidth={1100}
      ariaLabel={`Member profile — ${member.name || member.email}`}
      title={
        <span className="flex items-center gap-2 text-[13px]">
          <span className="text-ink-secondary">Team</span>
          <span className="text-ink-muted">/</span>
          <span className="text-ink-secondary">{member.department_name ?? "No department"}</span>
          <span className="text-ink-muted">/</span>
          <span className="font-semibold text-ink">{member.name || member.email}</span>
        </span>
      }
      headerActions={
        <div className="flex items-center gap-2">
          {canImpersonate && canManage && member.status === "active" && (
            <Button variant="ghost" icon={<LogIn size={14} />} onClick={() => onLoginAs(member)}>
              Log in as
            </Button>
          )}
          {canManage && (
            <Button variant="secondary" onClick={toggleStatus}>
              {member.status === "disabled" ? "Enable account" : "Disable account"}
            </Button>
          )}
          {canManage && (
            <Button variant="primary" disabled={!dirty || saving} onClick={save}>
              {saving ? "Saving…" : "Save"}
            </Button>
          )}
        </div>
      }
    >
      <div className="grid gap-5 p-5" style={{ gridTemplateColumns: "272px 1fr" }}>
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-border bg-surface p-5 shadow-stone">
            <div className="flex items-center gap-3">
              <Avatar
                userId={member.id}
                hasImage={member.profile_pic_r2_key}
                name={member.name ?? member.email}
                size={56}
              />
              <div className="min-w-0 flex-1">
                {canManage ? (
                  <WrappingNameInput
                    value={draft.name}
                    placeholder={member.email}
                    onChange={(name) => setDraft((d) => ({ ...d, name }))}
                  />
                ) : (
                  <div className="break-words font-serif text-[20px] font-semibold text-ink">
                    {member.name || member.email}
                  </div>
                )}
                <div className="font-mono text-[11px] text-ink-muted">{empCode(member.id)}</div>
                <div className="mt-1.5">
                  <Badge tone={status.tone}>{status.label}</Badge>
                </div>
              </div>
            </div>
            <div className="mt-4 flex flex-col gap-2 border-t border-border-subtle pt-4 text-[12.5px]">
              <div className="flex justify-between gap-3">
                <span className="text-ink-muted">Email</span>
                <span className="truncate font-mono text-[11.5px] text-ink">{member.email}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-ink-muted">Phone</span>
                <span className="font-mono text-[11.5px] text-ink">
                  {member.phone ? formatPhone(member.phone) : "—"}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-ink-muted">Joined</span>
                <span className="font-money text-[11.5px] text-ink">
                  {member.joined_at ? fmtDate(member.joined_at) : "—"}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-ink-muted">Last login</span>
                <span
                  className={cn(
                    "font-mono text-[11.5px]",
                    member.last_login_at ? "text-ink" : "text-err",
                  )}
                >
                  {member.last_login_at ? relativeTime(member.last_login_at) : "never"}
                </span>
              </div>
            </div>
          </div>

          {member.status === "active" && !member.last_login_at && (
            <div className="rounded-lg border border-accent bg-warning-bg p-4">
              <Eyebrow className="text-warning-text">Reminder</Eyebrow>
              <p className="mb-0 mt-1 text-[12px] leading-relaxed text-warning-text">
                This account has never been signed in. Confirm whether this member needs
                access — otherwise disable it to free the seat.
              </p>
            </div>
          )}
          {member.status === "disabled" && member.status_reason && (
            <div className="rounded-lg border border-err bg-err-bg p-4">
              <Eyebrow className="text-err">Disabled</Eyebrow>
              <p className="mb-0 mt-1 text-[12px] leading-relaxed text-err">
                {member.status_reason}
              </p>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <SegmentedTabs<ProfileTab>
            value={tab}
            onChange={setTab}
            options={[
              { value: "details", label: "Details & Assignment" },
              { value: "permissions", label: "Permissions" },
              { value: "activity", label: "Activity Log" },
            ]}
          />

          {tab === "details" && (
            <div className="rounded-lg border border-border bg-surface shadow-stone">
              <div className="border-b border-border-subtle px-5 py-3">
                <Eyebrow>Assignment</Eyebrow>
              </div>
              <div className="grid gap-x-6 gap-y-4 p-5" style={{ gridTemplateColumns: "1fr 1fr" }}>
                {canManage && (
                  <>
                    <Field label="Sign-in email">
                      <input
                        type="email"
                        aria-label="Sign-in email"
                        value={draft.email}
                        onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))}
                        className={FIELD_SELECT_CLS}
                      />
                    </Field>
                    <Field label="Phone">
                      <PhoneInput
                        value={draft.phone}
                        onChange={(phone) => setDraft((d) => ({ ...d, phone }))}
                        aria-label="Phone"
                        className={FIELD_SELECT_CLS}
                      />
                    </Field>
                  </>
                )}
                <Field label="Company">
                  {multiCompany && canManage ? (
                    <div className="flex flex-wrap gap-1.5 py-1">
                      {companies.map((c) => {
                        const on = draft.company_ids.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            className={cn(
                              "rounded-md border px-2.5 py-1 text-[12.5px] transition-colors",
                              on
                                ? "border-primary bg-primary-soft font-medium text-primary-ink"
                                : "border-border bg-surface text-ink-secondary hover:border-border-strong",
                            )}
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                company_ids: on
                                  ? d.company_ids.filter((id) => id !== c.id)
                                  : [...d.company_ids, c.id],
                              }))
                            }
                          >
                            {c.name}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px] text-ink">
                      {(member.company_ids?.length
                        ? companies.filter((c) => member.company_ids!.includes(c.id))
                        : companies
                      )
                        .map((c) => c.name)
                        .join(", ") || "All companies"}
                    </div>
                  )}
                </Field>
                <Field label="Department">
                  <SearchableSelect
                    className={FIELD_SELECT_CLS}
                    value={draft.department_id == null ? "none" : String(draft.department_id)}
                    onChange={(v) =>
                      setDraft((d) => ({
                        ...d,
                        department_id: v === "none" ? null : Number(v),
                        position_id: null,
                      }))
                    }
                    options={[
                      { value: "none", label: "No department" },
                      ...departments.map((dep) => ({ value: String(dep.id), label: dep.name })),
                    ]}
                    disabled={!canManage}
                  />
                </Field>
                <Field label="Title">
                  <SearchableSelect
                    className={FIELD_SELECT_CLS}
                    value={draft.position_id == null ? "none" : String(draft.position_id)}
                    onChange={(v) =>
                      setDraft((d) => ({ ...d, position_id: v === "none" ? null : Number(v) }))
                    }
                    options={[
                      { value: "none", label: "No position" },
                      ...deptPositions.map((p) => ({ value: String(p.id), label: p.name })),
                    ]}
                    disabled={!canManage}
                  />
                  {isExternalPosition(positions.find((p) => p.id === draft.position_id) ?? null) && (
                    <div className="mt-1.5 rounded-md border border-accent bg-warning-bg px-3 py-2 text-[11px] leading-snug text-warning-text">
                      {EXTERNAL_POSITION_MESSAGE}
                    </div>
                  )}
                </Field>
                {/* Beside Title because the two are separate lists: a role made in
                    Roles & Permissions is never a Title (owner 2026-09-15 chose this
                    over merging them). No "none" option: every member holds a role. */}
                <Field label="Role">
                  <SearchableSelect
                    className={FIELD_SELECT_CLS}
                    ariaLabel="Role"
                    value={String(draft.role_id)}
                    onChange={(v) => setDraft((d) => ({ ...d, role_id: Number(v) }))}
                    options={roleOptions(roles, { id: member.role_id, name: member.role_name })}
                    disabled={!canManage || roles.length === 0}
                  />
                  <div className="mt-1 text-[11px] text-ink-muted">
                    What they can do. Title decides the pages they see.
                  </div>
                </Field>
                {/* Owner 2026-12-10: who may open a project is ticked per person.
                    Only someone ticked who manages members may change it. */}
                <Field label="Projects">
                  <label className="flex items-center gap-2 py-2 text-[13px] text-ink">
                    <input
                      type="checkbox"
                      checked={draft.can_create_projects}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, can_create_projects: e.target.checked }))
                      }
                      disabled={!mayTickProjects}
                    />
                    Can open projects
                  </label>
                  <div className="text-[11px] text-ink-muted">
                    {mayTickProjects
                      ? "Shows New Project for them."
                      : me?.id === member.id
                        ? "Nobody can change this on their own account."
                        : "Only someone who can open projects may change this."}
                  </div>
                </Field>
                <Field label="Sales orders">
                  <label className="flex items-center gap-2 py-2 text-[13px] text-ink">
                    <input
                      type="checkbox"
                      checked={draft.can_view_other_sales}
                      onChange={(e) =>
                        setDraft((d) => ({ ...d, can_view_other_sales: e.target.checked }))
                      }
                      disabled={!canManage}
                    />
                    See and edit every salesperson's orders
                  </label>
                  <div className="text-[11px] text-ink-muted">
                    Open and process any sales order, here and on the POS.
                  </div>
                </Field>
                <Field label="Team">
                  <input
                    list={`team-divisions-${member.id}`}
                    value={draft.division}
                    onChange={(e) => setDraft((d) => ({ ...d, division: e.target.value }))}
                    disabled={!canManage}
                    placeholder="e.g. Driver Fleet"
                    className="w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink outline-none focus:border-primary disabled:bg-surface-2 disabled:text-ink-muted"
                  />
                  <datalist id={`team-divisions-${member.id}`}>
                    {divisionSuggestions.map((d) => (
                      <option key={d} value={d} />
                    ))}
                  </datalist>
                </Field>
                <Field label="Reports to">
                  <div className="flex items-center gap-2">
                    {draft.manager_id != null && (
                      <Avatar
                        userId={draft.manager_id}
                        name={
                          members.find((m) => m.id === draft.manager_id)?.name ?? undefined
                        }
                        size={20}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <SearchableSelect
                        className={FIELD_SELECT_CLS}
                        value={draft.manager_id == null ? "none" : String(draft.manager_id)}
                        onChange={(v) =>
                          setDraft((d) => ({ ...d, manager_id: v === "none" ? null : Number(v) }))
                        }
                        options={[
                          { value: "none", label: "No manager (top level)" },
                          ...managerOptions(member, members),
                        ]}
                        disabled={!canManage}
                      />
                    </div>
                  </div>
                </Field>
              </div>
            </div>
          )}

          {tab === "details" && showPosPin && (
            <PosPinCard
              userId={member.id}
              memberName={member.name || member.email}
              canManage={canManage}
              pendingSave={!posPinSaved}
              autoOpen={pinPrompt}
            />
          )}

          {tab === "details" && canManage && member.status === "invited" && (
            <InvitationCard
              key={member.email}
              userId={member.id}
              email={member.email}
              onChanged={onChanged}
              onCancelled={() => {
                onChanged();
                onClose();
              }}
            />
          )}

          {tab === "details" && canManage && member.status !== "invited" && (
            <FieldPinCard userId={member.id} memberName={member.name || member.email} />
          )}

          {tab === "details" && canManage && member.status !== "invited" && (
            <FullAccessGranterCard key={member.id} userId={member.id} memberName={member.name || member.email} />
          )}

          {tab === "details" && canManage && member.status !== "invited" && (
            <div className="rounded-lg border border-border bg-surface shadow-stone">
              <div className="border-b border-border-subtle px-5 py-3">
                <Eyebrow>Account access</Eyebrow>
              </div>
              <div className="flex flex-col gap-3 p-5">
                <div>
                  <div className="text-[11.5px] text-ink-muted">Set a new password</div>
                  <div className="mt-1 flex items-start gap-2">
                    <div className="relative flex-1">
                      <input
                        type={showPw ? "text" : "password"}
                        value={newPw}
                        onChange={(e) => setNewPw(e.target.value)}
                        placeholder="New password (min 12 characters)"
                        autoComplete="new-password"
                        className="w-full rounded-md border border-border bg-surface px-3 py-2 pr-10 text-[13px] text-ink outline-none focus:border-primary"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPw((s) => !s)}
                        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-ink-muted transition-colors hover:text-primary"
                        aria-label={showPw ? "Hide password" : "Show password"}
                        title={showPw ? "Hide password" : "Show password"}
                      >
                        {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    <Button
                      variant="primary"
                      icon={<KeyRound size={14} />}
                      disabled={pwBusy !== null || newPw.trim().length < 12}
                      onClick={setNewPassword}
                    >
                      {pwBusy === "set" ? "Setting…" : "Set password"}
                    </Button>
                  </div>
                  <p className="mb-0 mt-1.5 text-[11.5px] leading-relaxed text-ink-muted">
                    They sign in with their email and this password — it is not emailed, so
                    tell it to them directly. Use this when a member is locked out and cannot
                    receive a reset link.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
                  <span className="min-w-[220px] flex-1 text-[11.5px] text-ink-muted">
                    Rather they set their own? Email a one-time link instead.
                  </span>
                  <Button
                    variant="secondary"
                    className="h-auto min-h-9 py-1.5 text-center"
                    icon={<Mail size={14} />}
                    disabled={pwBusy !== null}
                    onClick={sendResetLink}
                  >
                    {pwBusy === "link" ? "Sending…" : "Send reset link"}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
                  <span className="min-w-[220px] flex-1 text-[11.5px] text-ink-muted">
                    Think their password is known to someone else? Sign them out and make them
                    choose a new one at next sign-in.
                  </span>
                  <Button
                    variant="secondary"
                    className="h-auto min-h-9 py-1.5 text-center"
                    icon={<KeyRound size={14} />}
                    disabled={pwBusy !== null}
                    onClick={requireNewPassword}
                  >
                    {pwBusy === "require" ? "Working…" : "Require password change"}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
                  <span className="min-w-[220px] flex-1 text-[11.5px] text-ink-muted">
                    Lost the phone with their authenticator app? Switch two-step sign-in off so
                    they can get back in.
                  </span>
                  <Button
                    variant="secondary"
                    className="h-auto min-h-9 py-1.5 text-center"
                    icon={<ShieldOff size={14} />}
                    disabled={pwBusy !== null}
                    onClick={resetTwoStepSignIn}
                  >
                    {pwBusy === "twostep" ? "Working…" : "Reset two-step sign-in"}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {tab === "permissions" && (
            <div className="rounded-lg border border-border bg-surface shadow-stone">
              <div className="flex items-center justify-between border-b border-border-subtle px-5 py-3">
                <Eyebrow>Permissions</Eyebrow>
                <Link to="/team?tab=roles" className="text-[12px] text-primary hover:underline">
                  Manage definitions in Roles →
                </Link>
              </div>
              <div className="flex flex-col gap-3 p-5">
                <div className="flex items-center justify-between gap-3 rounded-md border border-primary bg-primary-soft px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-primary-ink">
                      {role?.name ?? member.role_name}
                    </div>
                    <div className="truncate text-[11.5px] text-primary-ink">
                      {role?.description ||
                        (role
                          ? `${role.permissions.length} permission${role.permissions.length === 1 ? "" : "s"} granted`
                          : "Role details unavailable")}
                    </div>
                  </div>
                  <Badge tone="accent">Current role</Badge>
                </div>
                <div className="flex items-center justify-between px-1 text-[12.5px] text-ink-secondary">
                  <span>Position</span>
                  <span className="text-ink">{member.position_name ?? "—"}</span>
                </div>
                <div className="flex items-center justify-between px-1 text-[12.5px] text-ink-secondary">
                  <span>Visible companies</span>
                  <span className="text-ink">
                    {member.company_ids?.length
                      ? companies
                          .filter((c) => member.company_ids!.includes(c.id))
                          .map((c) => c.name)
                          .join(", ")
                      : "All companies"}
                  </span>
                </div>
                <p className="mb-0 mt-1 text-[11.5px] leading-relaxed text-ink-muted">
                  Page access follows the member's position; the role adds action
                  permissions on top. This profile only shows the assignment —
                  definitions live in Roles.
                </p>
              </div>
            </div>
          )}

          {tab === "activity" && (
            <div className="rounded-lg border border-border bg-surface shadow-stone">
              <div className="border-b border-border-subtle px-5 py-3">
                <Eyebrow>Activity Log</Eyebrow>
                {activity.data?.own_only && <p className="mt-1 text-[12px] text-ink-muted">Only the changes you made yourself are shown.</p>}
              </div>
              {activity.loading ? (
                <div className="p-5 text-[12.5px] text-ink-muted">Loading activity…</div>
              ) : (activity.data?.activity ?? []).length === 0 ? (
                <div className="p-5 text-[12.5px] text-ink-muted">
                  {activity.data?.own_only ? "You have no recorded changes on this member." : "No recorded activity for this member yet."}
                </div>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {(activity.data?.activity ?? []).slice(0, 50).map((row) => (
                    <li
                      key={row.id}
                      className="flex items-baseline justify-between gap-3 border-b border-border-subtle px-5 py-2.5 last:border-b-0"
                    >
                      <div className="min-w-0">
                        <span className="font-mono text-[11px] text-ink-secondary">
                          {row.action}
                        </span>
                        {row.summary && (
                          <span className="ml-2 text-[12px] text-ink-muted">{row.summary}</span>
                        )}
                      </div>
                      <span className="flex-none font-mono text-[10.5px] text-ink-muted">
                        {relativeTime(row.created_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </ResizableDrawer>
  );
}
