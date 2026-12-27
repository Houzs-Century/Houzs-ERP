import { useEffect, useState } from "react";
import { api } from "../api/client";
import { formatDate } from "./utils";

/** Request account removal, shared by the desktop Profile page and the phone profile. */
export const ACCOUNT_REMOVAL_TITLE = "Request account removal";

/** What the person is told before sending. Must agree with the public privacy page. */
export const ACCOUNT_REMOVAL_TEXT = [
  "Your request goes to the company's IT team, who will answer within 30 days.",
  "If your account is removed, your sign-in will be closed.",
  "Some records (payroll, attendance, orders, signed documents) must be kept by law or for the accounts. They are then no longer used.",
  "Asking does not end your job. Nothing changes until IT acts on it.",
].join("\n\n");

/** The line shown once a request is open. */
export const accountRemovalSent = (at: string): string =>
  `Request sent on ${formatDate(at)}. IT will answer within 30 days.`;

const URL_PATH = "/api/it-support/account-removal";

/** The open request's date, and the one action. A failed send is returned as `error`. */
export function useAccountRemoval() {
  const [sentAt, setSentAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const open = await api.get<{ sentAt: string | null }>(URL_PATH);
        setSentAt(open.sentAt);
      } catch {
        setSentAt(null);
      }
    })();
  }, []);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setSentAt((await api.post<{ sentAt: string }>(URL_PATH)).sentAt);
    } catch (e) {
      const why = e instanceof Error ? e.message : "";
      setError(`Your request was not sent. ${why} You can also email it@houzscentury.com.`);
    } finally {
      setBusy(false);
    }
  };

  return { sentAt, busy, error, send };
}
