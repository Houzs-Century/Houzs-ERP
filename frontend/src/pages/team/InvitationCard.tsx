import { useState } from "react";
import { Copy, Mail, X } from "lucide-react";
import { api } from "../../api/client";
import { useQuery } from "../../hooks/useQuery";
import { useToast } from "../../hooks/useToast";
import { useDialog } from "../../hooks/useDialog";
import { Button } from "../../components/Button";
import { copyNewInviteLink, emailProblemText, inviteExpiry } from "../../lib/invitations";
import { Eyebrow } from "./teamShared";
import type { Invitation } from "../../types";

export function InvitationCard({
  userId,
  email,
  onChanged,
  onCancelled,
}: {
  userId: number;
  email: string;
  onChanged: () => void;
  onCancelled: () => void;
}) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState<null | "send" | "copy" | "cancel">(null);
  const list = useQuery<{ invitations: Invitation[] }>(
    "/api/users/invitations",
    () => api.get("/api/users/invitations"),
  );
  const invitation =
    (list.data?.invitations ?? []).find((i) => i.email.toLowerCase() === email.toLowerCase()) ?? null;
  const expired = !list.loading && !list.error && (invitation === null || inviteExpiry(invitation) === "expired");

  async function send() {
    setBusy("send");
    try {
      const res = await api.post<{ email_sent?: boolean; email_problem?: string | null }>(`/api/users/${userId}/resend-invite`, {});
      if (res.email_sent) toast.success(`Invitation emailed to ${email}`);
      else toast.error(`${emailProblemText(res)} Use Copy link and send it to them yourself.`);
      list.reload();
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the invitation");
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    if (!invitation) return;
    setBusy("copy");
    const copied = await copyNewInviteLink(invitation);
    if (copied.ok) toast.success(copied.text);
    else toast.error(copied.text);
    setBusy(null);
  }

  async function cancel() {
    if (!invitation) return;
    if (
      !(await dialog.confirm({
        message: `Cancel the invitation for ${email}?\n\nTheir link stops working and they are removed from the list. You can invite them again later.`,
        confirmLabel: "Cancel invitation",
        cancelLabel: "Keep it",
        tone: "danger",
      }))
    )
      return;
    setBusy("cancel");
    try {
      await api.del(`/api/users/invitations/${invitation.id}`);
      toast.success("Invitation cancelled");
      onCancelled();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not cancel the invitation");
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-surface shadow-stone">
      <div className="border-b border-border-subtle px-5 py-3">
        <Eyebrow>Invitation</Eyebrow>
      </div>
      <div className="flex flex-col gap-3 p-5">
        <p className="mb-0 text-[12px] leading-relaxed text-ink-secondary">
          {list.error
            ? "The invitation could not be read just now. Close this and try again."
            : expired
              ? "The invitation has expired. Send a new one so they can join."
              : "They have not joined yet."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={<Mail size={14} />} disabled={busy !== null || list.loading} onClick={send}>
            {busy === "send" ? "Sending…" : expired ? "Send a new invitation" : "Send invitation again"}
          </Button>
          {invitation && !expired && (
            <Button variant="secondary" icon={<Copy size={14} />} disabled={busy !== null} onClick={copy}>
              Copy link
            </Button>
          )}
          {invitation && (
            <Button variant="ghost" icon={<X size={14} />} disabled={busy !== null} onClick={cancel}>
              Cancel invitation
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
