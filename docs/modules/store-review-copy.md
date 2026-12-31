# Store review copy

A demo copy of the ERP with invented data, for the Apple and Google store reviews; the stores are told it is a demo. Prepared, not switched on. Code: `frontend/functions/api/[[path]].ts`, decision in `frontend/functions/_lib/review-route.ts`.

## Switch
- Setting `STORE_REVIEW_COPY_EMAIL` on the Pages project holds the review sign-in address. Never written in code. Absent or blank: every request goes to production, unchanged.
- Service binding `REVIEW_APP` points at the review Worker.

## What goes to the copy
- Sign-in and forgot-password: decided by the address typed, in any case, spaces ignored. Nothing else counts on these two.
- Any other request with a token: only when the token starts `rv1.` (a dot cannot occur in a real token). The review Worker adds and removes the mark.
- A request with no token: the `hz_review` cookie, never on `/api/auth/*` or `/api/mcp`.
- The customer and supplier link pages (`/api/portal/*`, `/api/supplier-portal/*`) send their link's own token, which has no mark. On these two paths only, the `hz_review` cookie decides, and the review Worker passes the token on. A link therefore opens in the copy only in the browser where the review account is signed in.

## Rules
- A review request the copy cannot answer (no binding, or an error) gets 503. It never reaches production.
- A successful real sign-in (login, pin-login, totp/login, accept-invite) or sign-out removes the `hz_review` cookie. Nothing else does.
- A sign-in or forgot-password body over 4096 bytes is answered 413 while the copy is on.
- The address is read the way the backend reads it (`String(email)`, lower case, trimmed).

## Set-up, in order

Script: `backend/scripts/review-copy-setup.mjs`, run on the owner's Mac from the repository root. `MODE=plan` (default) only reads; `MODE=apply` needs the step's `CONFIRM` phrase. It prints no password, key or database address.

It reaches Supabase only through the Management API (`api.supabase.com`), with the owner's personal access token in `SUPABASE_ACCESS_TOKEN`, for the one project in `REVIEW_PROJECT_REF`. It reads that project's name back before anything, and refuses production, staging and `REVIEW_DENY_PROJECT_REFS`. Every request that reads or changes the database is one explicit transaction. Before any write it sends two probes (one fails half way, one rolls back) and stops unless both left nothing behind. Nothing secret is written to disk for a request. `REVIEW_ADMIN_DATABASE_URL`, when set, carries the SQL instead.

The Supabase CLI is deliberately not used. As of 2026-12-30, `supabase@2.122.1 db query --linked`, run against a local stand-in API, could ask the project for a writing database login before sending any SQL and, failing to connect with it, delete the project's network bans.

Make the token for the copy's project only, everything read-only except Database (read and write), with a short expiry. Revoke it when the set-up is done.

| # | Who | What |
|---|---|---|
| 1 | Owner | Supabase dashboard, Account, Access Tokens: make a token, then `read -rs SUPABASE_ACCESS_TOKEN; export SUPABASE_ACCESS_TOKEN`. `npx wrangler login`, `gh auth login`; `export REVIEW_PROJECT_REF=<the copy's project>` |
| 2 | Owner | Plan: `node backend/scripts/review-copy-setup.mjs`. Check the project name on the second line, and the pg_cron and other-roles lines |
| 3 | Owner | Rehearse: add `MODE=rehearse`. The whole move and its proofs run, then `ROLLBACK` |
| 4 | Owner | Move: `MODE=apply CONFIRM="MOVE EARLIER CONTENT ASIDE"`. Ends by signing in as `review_app` through the session pooler |
| 5 | Developer | Make what `[env.review]` in `backend/wrangler.toml` binds (the R2 bucket and a KV namespace) |
| 6 | Owner | `read -rs REVIEW_ACCOUNT_EMAIL; export REVIEW_ACCOUNT_EMAIL`, then `STEP=secrets MODE=apply CONFIRM="STORE THE REVIEW SECRETS"`. It prints the Hyperdrive id |
| 7 | Developer | `[env.review]` in `backend/wrangler.toml` binds the Hyperdrive config and the KV namespace |
| 8 | Developer | The review Worker's own settings, which step 6 does not store: `npx wrangler secret put <name> --env review` in `backend` for `REVIEW_PROJECT_REF`, `SUPABASE_URL` and `STORE_REVIEW_COPY_EMAIL` (same value as the GitHub secret). The repository is public, so none of the three is written in it |
| 9 | Developer | Actions, "Store review copy (rebuild)", mode apply: builds the database, then deploys the review Worker from the same commit. See `store-review-copy-build.md` |
| 10 | Developer | Add the service binding below to `frontend/wrangler.toml` and merge, only after the Worker exists |
| 11 | Owner | `STEP=switch-on MODE=apply CONFIRM="SWITCH THE REVIEW COPY ON"`, with `REVIEW_ACCOUNT_EMAIL` set |
| 12 | Owner | GitHub, Actions, Deploy, Run workflow on `main`: a Pages setting takes effect only at the next deployment |

The service binding (a config change, never a script step):

```toml
[[services]]
binding = "REVIEW_APP"
service = "houzs-erp-review"
```

`frontend/wrangler.toml` also serves the staging Pages project, which gets the binding too; without the setting it is not used.

`STEP=secrets` stores the GitHub secrets `REVIEW_DATABASE_URL`, `REVIEW_PASSWORD_HASH` and `STORE_REVIEW_COPY_EMAIL` (from `REVIEW_ACCOUNT_EMAIL`; reported missing when it is neither given nor already there). `switch-on` sets `STORE_REVIEW_COPY_EMAIL` on the Pages project `houzs-erp` with `wrangler pages secret put`, and refuses until the binding is in `frontend/wrangler.toml`.

The Cloudflare account for the `wrangler pages` commands is the `account_id` of `backend/wrangler.toml`, so a login that sees several accounts works; the script stops if it cannot be read.

The pooler host is read from the project's pooler settings; if that fails, set `REVIEW_POOLER_HOST` to the session pooler host shown under Connect in the Supabase dashboard.

## When a step does not answer
- The move or the put-back that gets no proper answer is read back, and the script says which it is: it happened (the closing checks run), it did not (yet), or unknown. After a lost answer the statement may still be running: wait a few minutes and run the plan again. If a plan of the move then says `already moved: yes`, run `STEP=check`: the closing checks have not run.
- `MOVED BUT NOT CHECKED`: `STEP=check` (read-only, no phrase) repeats the entry check and the `review_app` sign-in.

## Undo
- Switch off: `STEP=switch-off MODE=apply CONFIRM="SWITCH THE REVIEW COPY OFF"`, then step 12.
- Put the earlier content back: `STEP=reverse MODE=apply CONFIRM="PUT EARLIER CONTENT BACK"`, after switching off.

## What has run (as of 2026-12-30)
Steps 1 to 6 ran against the real services with a one-project token: the plan, the rehearsal, the move, `STEP=check` and `STEP=secrets` all finished, and `review_app` signed in through the pooler. Steps 7 and 8 are done and the Worker is uploaded. The rehearsal of step 9 (mode plan) found the invented records did not fit the live structure; that is fixed, and its screens passed in run 52658151049, which then stopped because the copy lacked an extension. The copy must hold every extension the build names in schema `extensions`; that is `pg_trgm` (added by hand on 2026-12-30) and, once `scm_packed_rows` is on production, `pgcrypto` (NOT added yet: add it before the next rebuild). The full plan passed in run 52658922313. The first apply (52661883006) stopped at the pictures, before the database: the job did not name the environment that holds the Cloudflare secrets. UNTESTED until they run: step 9 mode apply with that fixed, steps 11 and 12, and the undo steps against the real project.
