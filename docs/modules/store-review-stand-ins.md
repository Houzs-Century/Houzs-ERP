# Store review copy: stand-ins

The demo copy the app stores are told about holds invented data and calls no outside service. Screens that need one are answered inside the copy's own Worker. Code: `backend/src/review/stand-ins/`. Only `backend/src/review/` imports it, so the live Worker does not carry it.

## How it works
- The routes are the live routes, unchanged, so each screen needs the same permission as on the live system.
- `standInEnv` points the app's service settings at `.invalid` addresses with placeholder keys; `standingIn` answers those, and the mail and AI addresses, without sending anything. Every other address still goes to the copy's fetch guard.

| Screen | What answers |
|---|---|
| Mail | "sent", then "delivered" |
| IT Support, account removal | A small ticket list in `public.review_standin_items`. Codes start `DEMO-`. Files up to 2 MB. |
| Meetings | Rooms, bookings, files, links and log in the same table. A repeating booking makes one meeting. No mail, no video link. |
| AI scans, translation, assistant | One fixed answer per kind of reading (`ai.ts`), each saying "Demo answer". Nothing is read from the file. |
| AutoCount | Writes are accepted with a `DEMO-` number; reads say there is no account book. |
| Venture Portal | "applied" |

Maps have no stand-in and no key: route screens say maps are not set up.

## Starting rows
`STAND_IN_SEED` (`seed.ts`) is a list of SQL statements for the copy's build, safe to run again. It needs the `HOUZS` company to exist. Dates are set from the day it runs.

## Changing a prompt
Each AI answer is chosen by a phrase of the app's prompt. `backend/tests/reviewStandIns.test.ts` fails when a phrase is no longer sent.
