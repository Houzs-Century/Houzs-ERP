## The phone app offered notification settings that cannot work [low]

<!-- area: Mobile -->
<!-- status: fixed -->

**Symptom.** The app showed a Notification settings row marked Unavailable, a note about categories that do not exist, and asked to turn on location "for this browser".

**Root cause (traced).** The row was drawn whether or not the device can show browser notices, and the words assumed a browser.

**Fix.** The row is hidden where unsupported, the note is gone, and inside the app the message says app. Push notifications are not built.

**Test.** `auth/AuthGate.wideScreenInApp.test.tsx`. Seen to fail against `main` before the change.

**Ref.** Store readiness review, 2026-12-27.
