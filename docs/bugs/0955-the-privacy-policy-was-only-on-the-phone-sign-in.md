## The privacy policy link was only on the phone sign-in page [low]

<!-- area: Auth -->
<!-- status: fixed -->

**Symptom.** Once signed in, or on a computer, there was no way to reach the privacy policy.

**Root cause (traced).** The only link was written into `MobileLogin`.

**Fix.** One constant (`lib/privacyPolicy.ts`), linked from the computer sign-in, both profile pages and the phone sign-in.

**Test.** `auth/AuthGate.wideScreenInApp.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
