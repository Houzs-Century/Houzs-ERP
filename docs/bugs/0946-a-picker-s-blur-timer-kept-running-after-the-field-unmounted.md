## A picker's blur timer kept running after the field unmounted, and failed main's frontend deploy [high]

<!-- area: Frontend + mobile -->
<!-- status: fixed -->

**Symptom.** 2026-12-23, the merge of #6790 (AI connector, one card per job): the `Deploy` run on
`main` concluded **failure** with `frontend: skipped`, so the frontend did not ship, while
`backend: success` — the backend did. The PR's own CI had been green minutes earlier on the same
code. The failing job was `frontend-tests (2)`, and every test in it passed: **510 test files,
4375 tests, 0 failures, 1 error** — `ReferenceError: window is not defined`, reported as an
Unhandled Error after the run.

**Root cause (traced).** Read from the job log (run 51409869068, job 158851303764), stack trace
and source both. The error's stack ends at `src/mobile/MobileDoHeaderEdit.tsx:224`, inside
`Timeout._onTimeout`, going into React's `dispatchSetState` → `resolveUpdatePriority`, which
reads `window`:

```
onBlur={() => setTimeout(() => setShowDebtorSuggest(false), 150)}
```

The 150ms delay exists so a click on the suggestion list lands before the list closes. Nothing
cancels it. When the field unmounts inside that window, the timer still fires and calls
`setShowDebtorSuggest` on a component whose document has been torn down. In a browser that is an
invisible no-op; under jsdom, after the environment is disposed, React's scheduler touches
`window` and throws, and vitest counts an unhandled error as a failed FILE — so a shard with
every assertion passing exits non-zero.

Two things follow from that, and both are the reason this is filed `high` rather than as a flake:

1. **It fails a deploy that has nothing to do with it.** `MobileDoHeaderEdit.tsx` had not changed
   since 2026-11-26 (`eb42da2ce`, #6050). #6790 touched 17 files, none of them this one. Any PR
   whose merge happens to put this test in a shard where the unmount lands inside the 150ms
   window blocks the frontend deploy for whatever did merge.
2. **It was never one site.** The same uncancelled pattern stood at **nine** places across
   desktop and mobile — the enumeration is in the PR body. Fixing only the one named in the stack
   would have left eight loaded.

**Fix.** `frontend/src/hooks/useBlurDismiss.ts` — one hook, `afterBlur(dismiss)`, holding the
timer in a ref, clearing it on unmount, and replacing a pending timer rather than stacking a
second. `BLUR_DISMISS_MS = 150` lives there, so the delay is one number instead of nine. All nine
call sites now call it; `onBlur={() => setTimeout(` appears zero times under `frontend/src`.

Proven, not reasoned: `useBlurDismiss.test.tsx` asserts the dismissal still runs while mounted,
does NOT run after unmount, and does not fire twice when a second blur arrives mid-window. With
the `clearTimeout` on unmount deleted, **exactly one** of the three goes red
(`does NOT close after the field is gone`) and the other two stay green — run, then restored.
`tsc -b` clean; 640 test files / 5035 tests across `src/mobile`, `src/pages/scm-v2` and
`src/vendor/scm/components` pass with no unhandled error.

**What this does NOT fix.** Only this pattern. Any other `setTimeout` in the frontend that calls
setState and is not cancelled on unmount can fail a shard the same way; nothing yet forbids
writing a tenth one. A lint rule for "setState in an uncancelled timer" is the durable guard and
is not written here.

**A rule conflict this entry ran into.** CLAUDE.md makes an entry here MANDATORY on every fix PR;
`agent-guardrails` (`scripts/check-new-markdown.mjs`, landed 2026-11-26 in #6050) blocks every new
file under `docs/bugs/` except `README.md`, and the `frontend` required context rolls that job up,
so it blocks the MERGE. Both rules cannot hold. Measured 2026-12-24: `docs/bugs/` holds **14**
entries and the newest was added **2026-09-19** (#4156) — nothing has reached the ledger in three
months. This entry ships under the `docs-requested` label, on the reading that CLAUDE.md, an owner
rule, is what asks for the file. Which rule wins is the owner's decision, not this PR's, and the
label had to be applied before a push: `ci.yml` triggers on `pull_request` with default types, so
a label added afterwards is invisible to a re-run.

**Ref.** `fix/blur-timer-after-unmount`, 2026-12-24. Found while shipping
[#6790](https://github.com/Houzs-Century/Houzs-ERP/pull/6790); the stopgap that got that deploy
out was re-running the failed job. Ledger scaffold `scripts/new-bug.mjs` [gone] is still absent on
`main`, so the number was taken by listing `docs/bugs/`.
