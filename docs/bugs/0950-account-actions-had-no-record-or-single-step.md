## Invitations and passwords: record, single step, and the cashier PIN [medium]

<!-- area: Auth + permissions -->
<!-- status: fixed -->

**Symptom.** Some account actions left no history entry, an older invitation stayed open beside a newer one, and a password set by somebody else left the cashier PIN as it was.

**Root cause (traced).** Each door was written on its own, so the rules of one (history, cancel older links, limits) did not reach the others. Wrong tries were counted for the address alone.

**Fix.** One rule across the doors: a new invitation ends older ones, accepting is one batch, account actions are written to the history, the current password is limited per person, a device that signed in before has its own count, the forgot-password answer goes before the email, and a reset or an administrator's password clears the cashier PIN and says so.

**Ref.** Account and sign-in follow-up, 2026-12-26.
