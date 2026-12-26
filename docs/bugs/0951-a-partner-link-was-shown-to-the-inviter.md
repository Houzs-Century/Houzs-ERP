## A partner password link is emailed once the person has a password [medium]

<!-- area: Delivery, DO, returns -->
<!-- status: fixed -->

**Symptom.** The 3PL login panel offered a copy of the link for a person who already had a password.

**Root cause (traced).** The link route answered the link whatever the state of the account.

**Fix.** The link is handed back only while there is no password; afterwards it is emailed to the person.

**Ref.** Account and sign-in follow-up, 2026-12-26.
