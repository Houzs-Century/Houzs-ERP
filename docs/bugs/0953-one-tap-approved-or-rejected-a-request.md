## One tap approved or rejected a request, and a second tap sent it again [high]

<!-- area: HR -->
<!-- status: fixed -->

**Symptom.** On the leave, overtime and make-up punch cards a single tap rejected a request with no reason, and tapping again while it was sending sent it again.

**Root cause (traced).** The buttons posted directly with `reason: ""` and had no in-flight state. The same cards are used on the computer under My Requests and HR.

**Fix.** One review at a time, buttons wait while it sends, and Reject asks for a reason (`mobile/useRequestReview.ts`).

**Test.** `mobile/requestReview.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
