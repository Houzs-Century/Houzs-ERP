# Store review copy

Apple and Google reviewers sign in on the live address. Their requests go to a second Worker that holds invented data only. Code: `frontend/functions/api/[[path]].ts`, decision in `frontend/functions/_lib/review-route.ts`.

## Switch
- Setting `STORE_REVIEW_COPY_EMAIL` on the Pages project holds the review sign-in address. Never written in code. Absent or blank: every request goes to production, unchanged.
- Service binding `REVIEW_APP` points at the review Worker.

## What goes to the copy
- Sign-in and forgot-password: decided by the address typed, in any case, spaces ignored. Nothing else counts on these two.
- Any other request with a token: only when the token starts `rv_`. The review Worker adds and removes the mark.
- A request with no token: the `hz_review` cookie, never on `/api/auth/*` or `/api/mcp`.

## Rules
- A review request the copy cannot answer (no binding, or an error) gets 503. It never reaches production.
- A successful real sign-in or sign-out removes the `hz_review` cookie.
- A sign-in body over 4096 bytes is not searched; it is forwarded to production whole.
