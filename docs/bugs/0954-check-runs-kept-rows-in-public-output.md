## Read-only checks and repairs put row lines in the run log and artifact [high]

<!-- area: Auth + permissions -->
<!-- status: fixed -->

**Symptom.** Database checks run from Actions printed row lines and uploaded row files as plain artifacts.

**Root cause (traced).** `check-workflow-dump-artifacts.mjs` judged an upload by its file name only, and the scripts printed rows to stdout.

**Fix.** Row lines go through `scripts/lib/public-log-rows.mjs` (log gets a count); a workflow that reads the database uploads only sealed files, and only when `recipient_pubkey` is given. The guard now enforces that for such workflows.

**Ref.** Access follow-up, 2026-12-26.
