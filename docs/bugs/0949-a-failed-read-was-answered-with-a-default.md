## A check that could not be made was answered with a default [high]

<!-- area: Auth + permissions -->
<!-- status: fixed -->

**Symptom.** A moment of database or cache trouble could change what a request was answered with, without saying so.

**Root cause (traced).** Reads that decide access (a person's companies, the two-step challenge, the revoked-pass list, the company list on the member form) caught the error and carried on with a default.

**Fix.** The rule now: such a read answers "try again in a moment" (503), or falls back to the database. It is never answered as an ended sign-in and never as every company.

**Ref.** Account and sign-in follow-up, 2026-12-26.
