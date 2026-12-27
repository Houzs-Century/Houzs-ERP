## A driver on a wide screen in the phone app got the computer pages [high]

<!-- area: Mobile -->
<!-- status: fixed -->

**Symptom.** A driver or helper using the phone app on a tablet held sideways, or an unfolded phone, saw the computer pages, which have no Punch In / Out and no phone delivery run.

**Root cause (traced).** The layout was chosen by screen width alone (`useShellIsMobile`), whoever was using it and wherever it ran.

**Fix.** Inside the phone app, a fleet position keeps the phone layout at any width (`mobile/phoneOnlyInApp.ts`, used by `AuthGate`). Browsers are unchanged.

**Test.** `auth/AuthGate.wideScreenInApp.test.tsx`, `mobile/storeReadiness.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
