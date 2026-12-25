import { emailProblemText, invitationSentText, type SentInvitation } from "../lib/invitations";

export type FormOutcome = { title: string; body: string; link: string | null };

type InviteAnswer = {
  email?: string;
  invite_url?: string;
  email_sent?: boolean;
  email_problem?: string | null;
  active?: boolean;
  invitation?: SentInvitation;
};

/** What to tell the admin after the phone saves a member; null closes the form as usual. */
export function memberSaveOutcome(resp: unknown): FormOutcome | null {
  const r = (resp ?? {}) as InviteAnswer;
  if (r.invitation) {
    return {
      title: r.invitation.email_sent ? "Invitation sent" : "Email not sent",
      body: invitationSentText(r.invitation),
      link: null,
    };
  }
  if (r.active) {
    return { title: "Account created", body: `${r.email} can sign in with the password you set.`, link: null };
  }
  if (!r.invite_url) return null;
  return r.email_sent
    ? { title: "Invitation sent", body: `Emailed to ${r.email}. You can also copy the link and send it yourself.`, link: r.invite_url }
    : { title: "Invitation made, email not sent", body: `${emailProblemText(r)} Copy the link and send it to ${r.email} yourself.`, link: r.invite_url };
}
