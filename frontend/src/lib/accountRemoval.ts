import { useEffect, useState } from "react";
import { api } from "../api/client";
import { formatDate } from "./utils";

/** Request account removal, shared by the desktop Profile page and the phone profile. */
export const ACCOUNT_REMOVAL_TITLE = "Request account removal";

/** What the person is told before sending. Must agree with the public privacy page. */
export const ACCOUNT_REMOVAL_TEXT = [
  "Your request goes to the company's IT team, who will contact you.",
  "The company removes your account and the personal details it no longer needs.",
  "Records the law requires the company to keep are kept until that period ends.",
].join("\n\n");

/** The line shown once a request is open. */
export const accountRemovalSent = (at: string): string =>
  `Request sent on ${formatDate(at)}. IT will contact you.`;

const URL_PATH = "/api/it-support/account-removal";

/** The open request's date, and the one action. `send` answers whether it went; a failure is returned as `error`. */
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
      return true;
    } catch (e) {
      const why = e instanceof Error ? e.message : "";
      setError(`Your request was not sent. ${why} You can also email it@houzscentury.com.`);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { sentAt, busy, error, send };
}
