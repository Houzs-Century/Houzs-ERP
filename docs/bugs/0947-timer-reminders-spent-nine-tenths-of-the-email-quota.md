## Service-case timer reminders spent nine tenths of the email quota, crowding out the mail people wait for [high]

<!-- area: Service cases (ASSR) -->
<!-- status: fixed -->

**Symptom.** The owner, 2026-12-25: 「我们的 Mail Center 的功能也是蛮普及的…它也是很长不能
用」 and 「只要一天需要发三到五封的 email 的自动 email 就不要发了，因为它占用太多 resend 的
份额了…要不然我们的广打会直接 over」.

**Root cause (measured, not guessed).** Counted on the production database on
2026-12-25, over the 30 days to that date, grouped by `email_outbox.purpose`:

| purpose | 30 days | per day | recipients | not sent |
| --- | --- | --- | --- | --- |
| `assr_alert_approaching_breach` | 1,387 | 46.2 | 10 | 49 |
| `assr_alert_breach` | 1,358 | 45.3 | 10 | 64 |
| `assr_alert_half_time` | 162 | 5.4 | 1 | 1 |
| `assr_daily_digest` | 54 | 1.8 | 8 | 1 |
| everything else, 6 purposes | 323 | 10.8 | — | 10 |
| **total** | **3,284** | **109.5** | | **125** |

So four service-case SLA purposes were **2,961 of 3,284 outbound mails, 90%**, to
ten people — about nine a day each, about stage timers. `password_reset` was 8
in the same 30 days and `member_invite` was 3: the two kinds of mail a person is
actually sitting and waiting for were **11 of 3,284**, sharing a quota with a
flood 270 times their size. 114 of the 125 failures were in those four purposes.

The mechanism was never a bug in the alert logic — `assrAlerts.ts` did exactly
what it was written to do, and its own header said so: *"Channels: email always
(reuses sendEmail). WhatsApp / Telegram stubs"*. The defect is that a stage
timer was given the most expensive, most rate-limited channel in the system,
while an in-app channel built for precisely this already existed next door
(`assrNotify.ts`, owner spec 2026-07-15) and was wired only to case creation and
reassignment.

**Fix.** The three SLA alerts and the daily digest now post an in-app notice via
`postPersonalNotice` instead of sending mail. Nobody stops being told anything:
the recipient rule is byte-for-byte the rule the mail used — the person who owns
the case, and the `service_cases.manage` holders only when nobody owns it —
which is what `tests/assrAlertRecipients.test.ts` was rewritten to hold, reading
the notice rows instead of the mail log with the same expectations. Notices are
grouped one per (recipient set, event) exactly as `sendAssrMails` grouped the
mail, so a scan that breaches forty cases is one banner item naming forty rather
than forty items: moving a flood from the inbox to the banner is not a fix.
Expected effect on the quota: 109.5 mails a day to about 11.

`loadAssrManagers` is now the single definition of who an ASSR manager is, and
`loadAssrMailManagers` a projection of it, because the alerts need `users.id`
while the escalation mail (unchanged, still email) needs the address, and the
two must never disagree about who that is. `assr_email_muted` is still honoured;
it was a mute on the mail and is now a mute on being copied at all, which is the
quieter direction and the point of the change.

**One defect introduced and caught before it shipped, recorded because the trap
is reusable.** The first version keyed the notice on `assr_cases.assigned_to`.
The scan's `LEFT JOIN users` carries `AND u.status = 'active' AND
COALESCE(u.assr_email_muted, 0) = 0`, so `assignee_email` goes NULL for a
disabled or muted assignee — and that NULL *is* the mechanism by which an
unwatched case falls back to the managers. `assigned_to` never goes NULL, so the
notice would have gone to a disabled person and the managers would have been
told nothing: a case nobody is looking at, reported as notified. Found by the
two existing tests that assert exactly that fallback, and confirmed by injecting
the fault deliberately — keying on `assigned_to` fails those two tests and only
those two. The query had been read from a checkout that was behind `origin/main`
and did not yet carry the JOIN conditions. **Read the file in the tree you are
about to change.**

**Guard.** `tests/assrAlertRecipients.test.ts`, 15 tests: 9 fail on `origin/main`
(`7b0c557`) and 15 pass with the fix, the 6 that keep passing being the
escalation mail, which is untouched. One of them asserts that an alert run and a
digest run write **zero** rows to `email_outbox` and call Resend not at all,
while the people are still told in the app — that is the whole claim of this
change in one assertion.

**Ref.** 2026-12-25, branch `fix/assr-alerts-in-app-not-email`.
