## Mail prepared by the AI that leaves the company waits for the person's Approve [medium]

<!-- area: Auth + permissions -->
<!-- status: fixed -->

**Symptom.** A reply prepared by an AI app to someone outside the company was finished from the chat.

**Root cause (traced).** `confirm_action` sent meetings, mail and notes directly; only route writes could be filed on the ERP approval list.

**Fix.** Any email or reply with a recipient outside our own companies is filed on the approval list and sent only from the person's Approve click.

**Ref.** AI Connector follow-up, 2026-12-26.
