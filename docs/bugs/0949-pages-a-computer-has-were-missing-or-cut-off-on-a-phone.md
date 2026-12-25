## Pages and buttons a computer has were missing or cut off on a phone [medium]

<!-- area: Mobile -->
<!-- status: fixed -->

**Symptom.** On a phone, many pages said they could not be opened or were not in the menu (MRP among
them), phone screens lacked buttons the computer had, and line-entry forms and toolbars ran off the
side of the screen.

**Root cause (traced).** The phone app resolved an address only to its own screens and answered
"desktop only" or "not found" for every other page, so each new computer page was missing on phones
until somebody wrote a second screen for it. Separately, several pages used fixed column widths or
rows that did not wrap, which a narrow screen cuts.

**Fix.** An address with no phone screen now opens the computer page inside the phone frame and is
listed in the phone menu; phone screens carry a "Full page" button to the same record; MRP has its
own card layout; the cut rows stack on narrow screens. `routeManifestDrift.test.ts` fails if any
computer page would answer "not found" on a phone.

**Ref.** Branch `feat/phone-has-every-page`, 2026-12-25.
