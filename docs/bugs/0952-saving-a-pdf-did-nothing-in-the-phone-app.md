## Saving a PDF did not reach the phone app [medium]

<!-- area: Mobile -->
<!-- status: fixed -->

**Symptom.** Download on a PDF did nothing inside the phone app.

**Root cause (traced).** `deliverPdf` and the share calendar called `doc.save()`, which clicks a link that is not on the page; the app's download handler does not see it.

**Fix.** Both go through `deliverPdfBlob`, which puts the link on the page.

**Test.** `vendor/scm/lib/pdf-save.test.ts`, `pages/ShareCalendar.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
