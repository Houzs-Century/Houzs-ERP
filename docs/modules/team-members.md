# Team — Members & Invitations

The System > Team > Members surface: the member list, lifecycle actions
(invite, edit, enable/disable, resend, revoke, reset-password, impersonate),
the pending-invitations queue, POS PIN issuance, and company-scoped staff
pickers. Used by anyone holding `users.read`/`.manage`, plus a scoped
Sales-Director carve-out for their own department.

## Statuses and flow

- `users.status`: `PATCH /:id` accepts `active` or `disabled`. Switching on a
  member who never accepted their invitation (no password, no crew PIN) stores
  `invited` again and emails a new invitation; changing the email of a member
  still waiting moves the invitation to the new address and sends it again.
  Both answer `invitation: {email, email_sent}`.
- Inviting someone already on the list (`POST /invite`) keeps their department,
  Title, reports-to, phone and companies when the form leaves them out or empty;
  clearing one is done on their profile. A kept Title that belongs to another
  department is dropped.
- Invite, both Resend routes and reset-password also answer `email_problem`:
  null when the email went, else why not, in words (`emailProblem`,
  `services/email.ts`). Desktop and phone show it beside the link to copy.
- `GET /api/users` carries `invite_expired`; the list shows "Expired". Both
  Resend routes renew an expired invitation for 14 days; Copy Link still refuses it.
- Changing the sign-in email of a member who has joined emails a notice to the
  old and the new address (`services/signInEmailNotice.ts`). The desktop profile
  edits email and phone; the phone offers Add and Edit member only with
  `users.manage` or the Sales Director position.
- A pending member's desktop profile has the Invitation card (send, copy link,
  cancel); the phone has the Pending Invitations card. Both ask first, with
  "Cancel invitation" and "Keep it"; a question that starts with "Cancel" shows
  "Go back", not a second "Cancel" (`frontend/src/lib/dialogWords.ts`).
- Invitation rows: `pending` → `accepted` (`accepted_at` set) or **cancelled**
  (row deleted, and its placeholder user deleted with it). "Expiring soon
  (<2d)" / "Expired" are computed client-side from `expires_at`
  (`frontend/src/lib/invitations.ts`, shared desktop/mobile).
- A pending person exists **twice**: a `status='invited'` user row and an
  `invitations` row. The stat card counts the former; the Pending
  Invitations table lists the latter (expired rows included) — counts can
  legitimately differ.

Switching an account off (`PATCH` `status: disabled`, or `DELETE`) leaves booth cashier entries as they are: they are a separate list. The answer names, in `booth_cashiers`, each entry still on in the admin's companies with the same phone number or name (`services/boothCashiers.ts`; `booth_cashiers_unchecked` when the list could not be read), and the Team screens say so with a way to open it (`hooks/useBoothCashierNotice.ts`).

## Permissions

- `users.read` (or the Sales-Director carve-out) — see the lists.
- `users.manage` — every mutation: invite, edit (incl. enable/disable),
  resend, revoke, reset-password, impersonate/totp actions, department lead
  + headcount, Titles (positions) CRUD, role assignment.
- **Can open projects** (`can_create_projects`, owner 2026-12-10): `PATCH /:id`
  changes it only for a caller who has it and holds `users.manage`
  (`projectCreatorTickRefusal`); sending the value it already has is no change;
  a scoped Sales Director's PATCH strips it. Desktop profile and phone edit offer
  it from `canChangeProjectCreators` (the phone form drops the field otherwise).
- **See and edit every salesperson's orders** (`can_view_other_sales`, ticket 2990-0089):
  `PATCH /:id` changes it for a caller with `users.manage`; a scoped Sales
  Director's PATCH strips it. Off for everyone by default. It opens Sales Orders
  only (`canViewAllSalesOrders`), see `docs/modules/sales-order.md`.
- `roles.manage` — `PUT /api/position-capabilities` (the Actions matrix) and
  `PUT /api/position-policy` (the Titles tab), a separate key from `users.manage`.
- **Invite carries a Role** (`POST /api/users/invite` `role_id`, required): the
  desktop modal's Role select (default `defaultRoleId` = the baseline role, the
  0-key placeholder) and the phone form's Role field both post it. Accepting
  the invite (`POST /api/auth/accept-invite`) keeps whatever Role an admin set
  on the profile in the meantime; the invitation's role fills in only if the
  placeholder row has none.
- **Scoped Sales Director** (`requirePermissionOrSalesDirector`): may invite
  into and edit within their OWN department without `users.manage`. An
  invite from this caller always gets the **baseline role**
  (`resolveDefaultRoleId`) regardless of what is posted; an edit from this
  caller is filtered server-side to name/phone/status/status_reason/division
  only — `role_id`, `position_id`, `department_id(s)`, `manager_id`,
  `company_ids`, `password`, `email`, `email_alias` are stripped even if the
  form sends them. Desktop and mobile must read the identical field list
  from one place (`memberEditFormFor` / `editMemberScope.tsx`).
- **Title gates menus, Role gates permissions** — they are different
  columns (`position_id` vs `role_id`); a role created in Roles &
  Permissions never appears under the Title picker. What a Title opens is its
  `position_policy` row (Roles & Permissions › **Titles**: cohort god / full /
  restricted / sales, profile, money / config / fleet); a new Title has no row
  and follows its name (an unknown name is full) until it is set there.
  Renaming a Title no longer changes anyone's access once its row exists.

## Passwords and the cashier PIN

`PATCH /api/users/:id` with a `password`, and `POST /invite` with a password on an account already on the list, clear that member's cashier PIN and answer `pos_pin_cleared: true`; the screens say to set it again. Sending an invitation again writes `user.invite_resend`.

## Two-step sign-in reset

`POST /api/users/:id/totp/disable` (`users.manage` + the account-takeover company
rule) switches a member's two-step sign-in off. "Reset two-step sign-in" on the
desktop profile's Account access card and in the phone's member actions; both
read `lib/resetTwoStep.ts`.

## Shop (POS) PIN

- `POST /api/pos/set-pin` (your own) takes `current_pin` or
  `confirm_password`. Setting (own or admin) and removing a
  PIN write `user.pos_pin.self_set` / `.set` / `.clear`, never the PIN.

On a phone the same card is under the member's actions (`frontend/src/mobile/MobilePosPin.tsx` in `MemberAccountActions.tsx`), for the same people and the same members.

## Crew PIN sign-in (staff code + PIN)

For drivers and helpers with no usable email (issue #5459 R3).

- **Who may hold one:** a member whose Title's `position_policy` row is
  cohort `restricted` + profile `driver_helper` (on the seed: Driver, Helper,
  Outsource Transporter). A Title with NO row is refused — it resolves to the
  full cohort. Rule lives once in `services/fieldPin.ts` `isFieldPinEligible`
  and is checked at set time, at sign-in, AND on every request of a PIN session.
- **Login:** the member's `scm.staff.staff_code` (`EMP-0042`); the screen fixes
  the `EMP-` prefix and the member types the digits. A staff code not in that
  shape cannot hold a PIN (the card says so).
- **Admin:** `GET`/`POST`/`DELETE /api/field-pin/:userId`, `users.manage`, plus
  the account-takeover company rule (`targetWithinActorCompanies`). Desktop
  `pages/team/FieldPinCard.tsx` on the profile Details tab; phone
  `mobile/MobileFieldPin.tsx` inside `MemberAccountActions`; both read
  `lib/fieldPin.ts`. Setting or removing a PIN ends that member's PIN sessions
  (`sessions.origin = 'field'`), never their password sessions. Audited as
  `user.field_pin.set` / `.replace` / `.clear`.
- **Storage:** `public.field_pins` (migration `20261110T1200_field_pins.sql`),
  PBKDF2 via `hashPassword`, compared with `verifyPassword` (constant-time).
  The PIN is never returned or logged. Obvious PINs (one digit repeated, a run)
  are refused at set time.
- **Sign-in:** `POST /api/auth/pin-login {login, pin, remember}` (`routes/fieldPinLogin.ts`).
  5 wrong PINs lock the account for 15 minutes on the `field_pins` row (holds
  when KV is down; a new PIN lifts it; audited `auth.field_pin.locked`). KV
  speed bumps: 5 per staff code and 30 per IP per 15 minutes. Failures go to
  `auth_failed_logins` with the staff code in the email column; successes are
  audited `auth.field_pin.login`.
- **What a PIN session reaches — enforced on the SERVER:** the session is
  minted with origin `field`, and `middleware/auth.ts` `fieldSessionRefusal`
  refuses (403 `field_session_scope`) every API outside `FIELD_API_PREFIXES`
  in `services/fieldPin.ts`, on both the signed-pass and DB auth paths. The
  list is the delivery board / job stops / POD and their photos, project crew
  pages, mileage, and the shell basics (notices, presence, push, selfie punch).
  `/api/pos` is deliberately absent (its exchange-web-session would mint an
  unconfined session). A 2FA member's challenge carries the field door through
  `/api/auth/totp/login`. If the Title stops being crew, every live PIN session
  is refused 401 on its next request.

## Required password change

After staff password hashes were exposed (`docs/staging-dump-artifact-exposure-coe.md`),
the owner approved forcing admins and finance staff onto a new password (2026-11-10).

- **Flag:** `users.password_change_required_at` (migration
  `20261110T1500_users_password_change_required.sql`). NULL = nothing required.
- **Sign-in with the flag set:** a correct password at `POST /api/auth/login` (or
  `/api/auth/totp/login` after the 2FA code) returns `password_change_required: true`
  and a 30-minute session with `sessions.origin = 'password_change'` — no signed
  pass, no staffId. A wrong password is refused exactly as before.
- **What that session reaches — enforced on the SERVER:** `middleware/auth.ts`
  `passwordChangeSessionRefusal` answers 403 `password_change_required` on every
  `/api/*` path behind the gate, on both the signed-pass and DB paths. `/api/auth/*`
  is outside the gate, so `GET /me` (returns `password_change_required: true`),
  `POST /logout` and `POST /me/password` work; `PATCH /me` refuses it.
- **The change:** `POST /api/auth/me/password {current, next, remember, app}`. With the
  flag set, `next` must differ from `current`. Success clears the flag; from a
  restricted session it ends EVERY session the member holds and returns a fresh
  ordinary `token` (+ `session_pass`). A redeemed reset link (`POST /api/auth/reset/:token`)
  also clears the flag.
- **Screen:** `frontend/src/auth/AuthGate.tsx` shows `ForcedPasswordChangeScreen`
  (`AuthScreens.tsx`) instead of either app shell while `/me` says
  `password_change_required` — one screen for desktop and phone.
- **Admin:** `POST /api/users/:id/require-password-change` (`users.manage` + the
  company rule) sets the flag and ends every session the member holds (audited
  `user.require_password_change`, with the count ended); `DELETE` on the same path
  clears a flag set by mistake (audited `.clear`). Button "Require password change"
  on the desktop profile (`TeamMemberProfile.tsx`) and on mobile
  (`MemberAccountActions.tsx`), both via `lib/requirePasswordChange.ts`.
- **Bulk:** `backend/scripts/require-password-change.mjs` (run via `run-script.yml`,
  plan by default). Population rules live in
  `backend/scripts/lib/password-change-population.mjs`.
- **Not affected:** crew PIN and POS PIN sign-in never ask for the password, so the
  flag does not apply to them (a field-door 2FA challenge stays a field session).

## Rules that must not break

- Invite links (`token` / `invite_url`) are live credentials — never give
  them a `getValue` (CSV export), never render them on screen; Copy Link
  goes straight to the clipboard. Only a hash is stored: Copy Link and Resend
  each make a new link and the earlier one stops working.
- A new password (changed, reset or required), disabling and removing a member
  end their AI connections too: they connect again.
- A shop tablet PIN: 10 wrong tries lock the member for 15 minutes, 100 a day;
  one address gives one member at most 20 a day and everyone 60 an hour. A
  refused try counts against nobody. The right PIN clears the short lock and
  that address's count; a new PIN clears all of the member's counts.
- A system's key (`services/serviceKeyScope.ts`) is not a person: Houzs
  Connect's does its staff sync and payment push only; the shared one reads
  the two smoke-check paths only (allow-list since 26 Dec 2026).
- Reset-password does **not** touch the account (hash, status, live
  sessions all unchanged) until the link is actually redeemed — do not
  reintroduce deleting the target's sessions on send, and never return the
  token/link to the admin (both were deliberately removed; returning the
  token was a silent account-takeover primitive).
- `POST /:id/impersonate` is registered **twice** on the same router; only
  the FIRST registration (wildcard-only, always a 1-hour session, reachable
  in prod) actually runs — the second (staging-flag door, 7-day session) is
  dead code and must stay dead until the owner explicitly picks a door.
  Deleting either registration is a security decision, not a cleanup.
- A member's company list is changed only for the companies the editor holds; a grant for another company stays as it was. While the editor's own companies cannot be read, the request is refused with 503 before it reaches the route (`middleware/companyContext.ts`). A company list that cannot be saved is answered 503 with what was and was not saved, never as an empty list. Anything on a full-access member needs full access (roles-permissions.md).
- Every write on `/api/users/:id` checks companies (`lib/actor-company-gate.ts`). Password, sign-in email, role, Title, company email, the two access ticks and deletion need ALL the member's companies; other details need ONE in common. A member keeps at least one company (disable instead of emptying the list). `tests/userInviteLinks.test.ts` walks every such route, so a new one needs the check too.
- A new password (own change, reset link, admin, re-invite) or a new sign-in email ends every reset link already sent (`services/passwordResetLinks.ts`). A new password (reset link, admin, invite with password) also lifts the wrong-password block for that email (`clearSignInBlocks`); a new crew PIN lifts both PIN locks.
- An invitation must name a company the inviter holds (400 otherwise); with none named it uses theirs. A scoped Sales Director's invite always joins the company they are working in. The phone invite and edit forms offer the company choice.
- `GET /invitations` never returns a link, and lists only accounts whose companies the reader holds. A Sales Director may re-invite only an account still `invited` in their own department; only an admin (`users.manage`) brings back a disabled one, by invitation or by PATCH `status`.
- Account-takeover actions (`impersonate`, `reset-password`,
  `totp/disable`) must require the target's companies to be a **subset** of
  the actor's `allowedCompanyIds`. An actor scope that could not be read
  (`undefined`) is refused; a target holding **no** grants is
  refused (a grant-less user's implicit "every active company" makes them
  the widest reach available, not the safest).
- Writing `users.name` or `users.status` fires an `AFTER` trigger into
  `scm.staff` in the **same statement** — an exception there rolls back the
  `users` write too, and the operator only sees a generic 500. Check the
  trigger's effect before trusting that 500 points at the route you changed.
- A PATCH from a scoped Sales Director must filter to the allowed field list
  **server-side** — hiding a field client-side is not enough; both mobile
  and the classic desktop panel have separately shipped this gap.
- Staff pickers (`GET /staff`, `/staff/pickable`, `/hr/pickers`) must all
  resolve company through the shared `staffCompanyScope` lib — `scm.staff`
  has no `company_id` of its own, it is derived from Team grants.
  `/staff/pickable` must always include the caller's own active row plus any
  `?include=` ids regardless of `onlySales` narrowing, capped at 50 ids (400
  over the cap — never silently truncated).
- `PATCH /staff/by-user/:userId/showroom` must verify the **target** is in
  the caller's company before writing — there is no `company_id` column on
  `scm.staff` to filter the write on directly.
- A PIN on a non-sales title must be refused up front by **both** PIN
  writers (`posPinWriteRefusal`) — otherwise it "saves" but the tablet login
  reads it as a permanently wrong PIN. A failed PIN-status read must never
  render as "no PIN" — that invites overwriting a working credential blind.
- A targeting PATCH (department/position/role/status/department_ids/
  company_ids/division) must bust the member's announcement banner cache
  (`bustBannerForUser`) — a session bust alone does not cover it.
- A change of company access ends the member's session passes after it is saved
  (`bustUserSessions`, in `PUT /:id/companies` and `PATCH /:id`): the TMS takes the
  companies from the pass (`companies` and `scm_config_writer`, claims version 6).

## Gotchas

- Both desktop and mobile invite/edit forms must change together in the
  same PR (`MobileModuleList` config, `member-invite-form.ts`,
  `MemberActions`) — mobile has repeatedly shipped a stale copy after a
  desktop-only fix (a blank-vs-`invited` seed bug, a Sales-Director field
  leak).
- The classic (`?tab=members`) and redesigned (`?tab=directory`) Team
  screens currently coexist — a scoping/permission fix must land on **both**;
  the classic panel independently shipped the same Sales-Director field leak
  after the redesign was already fixed.
- `/api/users` is one unbounded fetch — every filter, count and search on
  the list is computed client-side; there is no server pager to lean on.
- Impersonation is registered twice in `users.ts` — always confirm which
  registration Hono actually dispatches (the first) before changing either.

## Where the code is

- `backend/src/routes/users.ts` — member list, invite, edit,
  reset-password, impersonate (both registrations).
- `frontend/src/pages/Team.tsx` — classic Members tab + shell.
- `frontend/src/pages/team/TeamDirectory.tsx`,
  `frontend/src/pages/team/TeamInviteModal.tsx` — redesigned directory +
  invite modal.
- `frontend/src/pages/team/PosPinCard.tsx`,
  `frontend/src/pages/team/posPinEligibility.ts` — POS PIN card + gating.
- `frontend/src/mobile/MobileInvitations.tsx`,
  `frontend/src/mobile/MobileModuleList.tsx` — mobile invitations + member
  list.
- `frontend/src/mobile/member-invite-form.ts` — the shared scoped-caller
  field-list rule.
- `backend/src/routes/pos.ts` — POS PIN issue/reset/status routes.
- `backend/src/services/fieldPin.ts`, `backend/src/routes/fieldPinLogin.ts`,
  `backend/src/routes/fieldPinAdmin.ts` — crew PIN sign-in;
  `frontend/src/auth/CrewPinForm.tsx` (both sign-in screens),
  `frontend/src/pages/team/FieldPinCard.tsx`, `frontend/src/mobile/MobileFieldPin.tsx`.
- `backend/src/scm/lib/staffCompanyScope.ts` — staff-picker company
  derivation.
- `backend/src/routes/departments.ts` — department lead/headcount/code.
- `backend/src/routes/position-capabilities.ts`,
  `backend/src/services/positionCapabilities.ts` — the Actions matrix;
  `backend/src/routes/position-policy.ts` — the Titles tab.
- `frontend/src/pages/Positions.tsx` — Titles tab.
- `frontend/src/pages/Roles.tsx` — Roles editor.

## New positions

`POST /api/positions` writes the position's `position_policy` row from its name and department (`services/newPositionPolicy.ts`), so a later rename of either changes nobody's access; change it on the position policy screen. A position that has no row, and a member with no position, are still read from the name and department name.

## Staff reports tab

`/team?tab=reports` (`users.manage`) lists reports about chat messages, people and AI answers: `docs/modules/content-reports.md`.
