## The review account was refused when it asked for account removal [medium]

<!-- area: Auth -->
<!-- status: fixed -->

**Symptom.** Profile > Request account removal answered a refusal for the app-store review account. A store reviewer tries that button.

**Root cause (traced).** The deny-by-default list did not have `/api/it-support/account-removal`.

**Fix.** Listed; for that account the handler answers as sent and stores and sends nothing.

**Test.** `backend/tests/storeReviewLock.test.ts`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
