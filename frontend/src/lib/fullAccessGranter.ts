import { useEffect, useState } from "react";
import { api } from "../api/client";

export type FullAccessGranterStatus = { ticked: boolean; hasFullAccess: boolean; canChange: boolean };

export const FULL_ACCESS_GRANTER_LABEL = "May give full access";
export const FULL_ACCESS_GRANTER_HELP =
  "Only a ticked person can give someone full access, or change the sign-in, role or status of a ticked person. Nothing else changes for the others with full access.";

export const fullAccessGranterConfirmText = (name: string, tick: boolean): string =>
  tick
    ? `${name} will be able to give full access to anyone, and to tick others here.`
    : `${name} keeps full access but can no longer give it to anyone.`;

/** The tick of one member. The card is hidden for a member without full access, unless they are still ticked. */
export function useFullAccessGranter(userId: number) {
  const [status, setStatus] = useState<FullAccessGranterStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = `/api/users/${userId}/full-access-granter`;

  useEffect(() => {
    let current = true;
    setStatus(null);
    setFailed(false);
    api.get<FullAccessGranterStatus>(path).then(
      (s) => current && setStatus(s),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [path, attempt]);

  return {
    status,
    failed,
    shown: failed || (status !== null && (status.hasFullAccess || status.ticked)),
    editable: status !== null && status.canChange && (status.hasFullAccess || status.ticked),
    reload: () => setAttempt((n) => n + 1),
    save: async (ticked: boolean) => {
      await api.put(path, { ticked });
      setStatus((s) => (s ? { ...s, ticked } : s));
    },
  };
}
