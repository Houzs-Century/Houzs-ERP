# Store review copy: stand-ins

The demo copy the app stores are told about holds invented data and calls no outside service. Screens that need one are answered inside the copy's own Worker. Code: `backend/src/review/stand-ins/`. Only `backend/src/review/` imports it, so the live Worker does not carry it.

## How it works
- The routes are the live routes, unchanged, so each screen needs the same permission as on the live system.
- `standInEnv` points the app's service settings at `.invalid` addresses with placeholder keys; `standingIn` answers those, and the mail and AI addresses, without sending anything. Every other address still goes to the copy's fetch guard.

| Screen | What answers |
|---|---|
| Mail | "sent", then "delivered" |
| IT Support, account removal | A small ticket list in `public.review_standin_items`. Codes start `DEMO-`. Files up to 2 MB, their bytes in a column the lists do not read. |
| Meetings | Rooms, bookings, files, links and log in the same table. A repeating booking makes up to 60 entries and leaves out the dates the room is taken; a change or cancel applies to one entry or to it and the ones after. No mail, no video link. |
| Booking links | A link made in the copy opens the booking page: see the day, book, view, cancel (`guest-booking.ts`). |
| AI scans, translation, assistant | One fixed answer per kind of reading (`ai.ts`). Nothing is read from the file. What reaches the screen says "Demo answer" (the payment row carries it in the approval code); a reading that would only show a figure, such as a floor plan's size, returns none. |
| AutoCount | Writes are accepted with a `DEMO-` number and a key for each line (the stored row id times 1000, plus its number), so later edits and follow-on documents go through; reads say there is no account book. |
| Venture Portal | "applied", on the orders address and the four lists beside it |

Maps have no stand-in and no key: route screens say maps are not set up.

## Booking links
The copy opens one public address group that is otherwise closed: `/api/public/meetings/` for a link code starting `demo-` or a booking token (`refusals.ts`). The route's own rate limits apply. A link opens in a browser that is signed in to the copy.

## Starting rows
`STAND_IN_SEED` (`seed.ts`) is a list of SQL statements for the copy's build, safe to run again. It needs the `HOUZS` company to exist. Dates are set from the day it runs.

## Changing a prompt
Each AI answer is chosen by a phrase of the app's prompt. `backend/tests/reviewStandIns.test.ts` fails when a phrase is no longer sent.
