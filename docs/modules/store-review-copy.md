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
