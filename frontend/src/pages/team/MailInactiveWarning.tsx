import { Link } from "react-router-dom";
import { heldMailText, type UnassignedMailbox } from "../MailCenter/mail-unassigned";
import { Eyebrow } from "./teamShared";

/** Warns that switched-off mailboxes still hold mail, which no one can read until they are switched back on. */
export function MailInactiveWarning({ mailboxes }: { mailboxes: UnassignedMailbox[] }) {
  const held = mailboxes.filter((m) => m.state === "inactive" && m.threads > 0);
  const stray = mailboxes.filter((m) => m.state === "unregistered" && m.threads > 0);
  if (held.length === 0 && stray.length === 0) return null;
  return (
    <div role="alert" className="rounded-lg border border-accent bg-warning-bg p-4 lg:col-span-2">
      <Eyebrow>Mail nobody can see</Eyebrow>
      {held.length > 0 && (
        <>
          <p className="mb-1 mt-1 text-[12px] leading-relaxed text-warning-text">
            These mailboxes are inactive but still hold mail. It is in no one's inbox until the mailbox is active again.
          </p>
          <ul className="m-0 list-none space-y-0.5 p-0 text-[12px] text-ink">
            {held.map((m) => (
              <li key={m.address}>
                <span className="font-mono font-semibold">{m.address}</span>: {heldMailText(m)}
              </li>
            ))}
          </ul>
        </>
      )}
      {stray.length > 0 && (
        <p className="mb-0 mt-2 text-[12px] leading-relaxed text-warning-text">
          {stray.length} {stray.length === 1 ? "address that is" : "addresses that are"} not a mailbox also received mail (
          {stray.reduce((n, m) => n + m.threads, 0)} threads).
        </p>
      )}
      <p className="mb-0 mt-2 text-[12px]">
        <Link to="/mail-center" className="font-semibold text-primary hover:underline">
          Open Mail Center, Unassigned folder
        </Link>
      </p>
    </div>
  );
}
