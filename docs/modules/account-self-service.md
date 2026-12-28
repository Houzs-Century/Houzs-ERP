# Account Self-Service

What a signed-in member can change about their OWN account — display name, password, two-factor, profile photo — on either device. Admin actions on someone ELSE's account (invite, reset password, force-disable 2FA) are a different module: `docs/modules/team-members.md`. There is no permission gate here; the subject is always the caller, and every endpoint is `/me`-shaped or derives the user from the session.

## Statuses and flow

- `PATCH /api/auth/me` — display name only; everything else on the HR record is admin-owned.
- `POST /api/auth/me/password` `{current, next}` — verifies the current password and signs out every OTHER session; the caller stays signed in.
- `POST /api/auth/logout-all` — "Sign out of all devices" (Profile, both surfaces): ends every session of the caller, this one included. Refused while signed in as someone else. AI apps are disconnected separately (AI Connector, "My connected apps"; the phone shows it under AI Approvals).
- `GET /api/totp/status`, `POST /api/totp/setup` (returns a PENDING enrolment, enables nothing), `POST /api/totp/enable` `{code}` (returns backup codes — the only time they're ever sent), `POST /api/totp/disable` `{code}` (a current 6-digit code or a backup code, server-verified).
- `GET`/`POST /api/it-support/account-removal` — "Request account removal" (Profile, both surfaces): files an IT ticket titled `Account removal request` as the caller; one open at a time per company hub key; refused while signed in as someone else. Deletes, disables and signs out nothing.
- `PUT`/`DELETE /api/users/me/profile-pic`, and `GET /api/users/:id/profile-pic` for any user (this is what renders a teammate's avatar).
- Both desktop and mobile share the exact same logic through two modules — `useTotpEnrollment()` (the whole TOTP state machine) and `useProfilePicUrl()`/`useProfilePicture()` (photo fetch, compress, upload, delete, and the size limits). Neither surface owns a second copy of an endpoint, a limit, or a gate. A capability added to only one surface is the defect this module exists to prevent — add it to the shared module first, render it twice.

## How long a sign-in lasts

The server decides (`createPasswordSession` / `createFieldSession` in `backend/src/services/auth.ts`); `remember` and `app` from the client are wishes, only an exact `true` counts.

| sign-in | "Remember me" ticked | not ticked |
| --- | --- | --- |
| email and password, inside the phone app | 30 days from the sign-in, not renewed | 7 days |
| email and password, any browser | a year, renewed by use | 7 days |
| staff code and PIN (ticked by default in the app only) | 30 days from the sign-in | 12 hours |

A two-step challenge and the session a required password change re-issues keep the same choice. A signed pass and the outage fallback never outlast their session.

## Rules that must not break

- A device that signed in to an account before keeps its own count of wrong tries (`login-device:<id>`), apart from the count for the address. The server hands it a signed pass (`device` in the sign-in answer, `services/devicePass.ts`); the pass ends when the password changes.
- The current password asked for by `POST /api/auth/me/password` is limited per person (`currentPassword` in `services/authAttempts.ts`).
- A password set from a reset link, or by an administrator, clears that person's cashier PIN and says so. Changing your own password while signed in keeps it.
- A check that cannot be made (the two-step challenge, the list of companies) answers 503 "try again in a moment". It is never answered as an ended sign-in, and never as every company.
- A sign-in that did not work says why, in one place (`frontend/src/auth/loginErrors.ts`): no answer from the server is "Can't reach the ERP", never the save wording. When the password, PIN or code was accepted but `GET /api/auth/me` failed, the form keeps the token and "Try again" only repeats that read (a two-step code is accepted once). The same failure while opening the app with a token shows "Can't reach the ERP" with "Try again"; only a 401 ends the sign-in. A reset link that could not be asked for says it was not sent.
- `forgot-password` answers first and sends afterwards. A new invitation ends the older ones for that address, and accepting one is a single batch that ends the rest. Asking for a link, accepting an invitation and sending one again are written to `audit_events`.

- `POST /api/auth/forgot-password` answers the same for every address. When the password reset channel is off, or a mail was refused for the email limit in the last hour with none sent since, it answers `notice` (ask a manager or IT) for every address, decided before any account is read; no link is made.
- Disabling 2FA is gated identically on both surfaces, and the gate is the SERVER's — a code must always be posted to `/api/totp/disable`. The two surfaces may differ only in how they collect that code (desktop: an in-app prompt dialog; mobile: an inline field, since a browser `prompt()` is suppressed in several webviews and an installed PWA). A disable control that doesn't carry a code is a downgrade, not a simplification.
- The TOTP secret and backup codes exist in React state and NOWHERE else — no localStorage, sessionStorage, cookie, console, or query string. The setup key is rendered once because the member must copy it into an authenticator app; that is its only appearance.
- Backup codes are shown once and leave the screen only on explicit acknowledgment — never persisted (that would violate the rule above). On mobile they render as a full-viewport overlay specifically to survive a stray back-tap.
- A two-step code is accepted ONCE (2026-11-10): `users.totp_last_step` holds the 30-second step of the last code accepted (sign-in, enable or disable), and a code is accepted only when its step is later — a compare-and-set in `backend/src/services/totpCheck.ts`. So the code that just enabled 2FA, or just signed in, is refused if typed again; the member waits for the next code. Backup codes are unaffected (they were already single-use).
- The TOTP secret is sealed at rest (2026-11-10) when the `TOTP_ENCRYPTION_KEY` Worker secret is set: `users.totp_secret` then holds `enc:v1:<iv>:<ciphertext>` (AES-GCM, user id bound in), never the base32. Unset, it is stored plain exactly as before. A plain row is sealed the next time its owner signs in with a code. Once rows are sealed, removing or changing the key locks those members out of 2FA until an admin resets it (`backend/src/services/totpSecret.ts`).
- A failed 2FA status read must render as "could not be checked", never default to "off" — defaulting to disabled would offer an Enable button to an account whose 2FA is already on.
- The profile-photo size/dimension limits live only in the shared module and are checked AFTER compression, so the refusal reflects what would actually be uploaded — never re-declare either number at a call site.

## Gotchas

- `profile_pic_r2_key` is a cache-buster, not just a flag — it carries a timestamp prefix that must be appended as a query param on the image URL, or the browser keeps showing the old photo after a fresh upload. An upload must also reload the auth user so the new key reaches every avatar on screen.
- Mobile's avatar component shares the DATA path with desktop but not the markup — that split is intentional (different visual treatment); don't copy the fetch logic into the mobile file as a "fix".
- The mobile Security sub-screen unmounts on Back — anything meant to render only once inside it (like backup codes) needs the same full-viewport overlay treatment, or a back-tap silently loses it.
- `MobileLogin`'s TOTP challenge screen (answering 2FA at sign-in) is a different surface from this module (managing 2FA once signed in) — a fix to one does not touch the other.

## Where the code is

- `frontend/src/lib/totpEnrollment.ts` — shared TOTP state machine.
- `frontend/src/lib/profilePicture.ts` — shared photo fetch/compress/upload logic and size limits.
- `frontend/src/pages/Profile.tsx`, `frontend/src/mobile/MobileProfile.tsx` — desktop/mobile page shells.
- `frontend/src/mobile/MobileTwoFactorCard.tsx`, `frontend/src/mobile/MobileAvatar.tsx` — mobile 2FA and avatar components.
- `frontend/src/components/Avatar.tsx` — desktop avatar component.
