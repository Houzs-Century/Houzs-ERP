## Punch said too far to clock in, then allowed it [medium]

<!-- area: HR -->
<!-- status: fixed -->

**Symptom.** Outside the site the screen said "too far to clock in, move closer", yet the punch was accepted and marked outstation.

**Root cause (traced).** The words were written as a refusal; the server has never refused.

**Fix.** The screen says the person is outside the site and the punch may be marked outstation. The server is unchanged.

**Test.** `mobile/MobilePunch.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
