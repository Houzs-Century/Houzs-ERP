## Phone tabs led to pages the person cannot open [medium]

<!-- area: Mobile -->
<!-- status: fixed -->

**Symptom.** Orders, Service and Calendar tabs were shown to people who cannot open them, and tapping one gave a locked page. The app-store review account saw mostly locked tabs and had no demo records to look at.

**Root cause (traced).** The tab bar was fixed at four buttons; `canOrders`, `canService` and `canCalendar` were only checked after the tap. The review lock listed no Sales Order, service case or calendar read.

**Fix.** Only tabs that open are drawn. The review account can read invented demo records, held to the demo company (`storeReviewDemoOnly`); the setup script creates them when an operator runs it.

**Test.** `auth/AuthGate.wideScreenInApp.test.tsx`, `backend/tests/storeReviewDemoReads.test.ts`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
