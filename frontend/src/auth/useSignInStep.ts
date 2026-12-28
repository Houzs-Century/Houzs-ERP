import { useState } from "react";
import { useAuth } from "./AuthContext";
import { NotOpenedError, SIGN_IN_NOT_KEPT } from "./loginErrors";

export function useSignInStep() {
  const { retryOpen } = useAuth();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);

  async function run(step: () => Promise<void>, describe: (e: unknown) => string) {
    if (busy) return;
    const shown = err;
    setErr(null);
    setBusy(true);
    try {
      if (!accepted) {
        await step();
        return;
      }
      const opened = await retryOpen();
      if (opened === "failed") setErr(shown);
      if (opened === "ended") {
        setErr(SIGN_IN_NOT_KEPT);
        setAccepted(false);
      }
    } catch (e) {
      setErr(describe(e));
      setAccepted(e instanceof NotOpenedError);
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    setErr(null);
    setAccepted(false);
  }

  function edited() {
    if (accepted) startOver();
  }

  return { busy, err, accepted, run, startOver, edited };
}

export function useTryOpenAgain() {
  const { retryOpen } = useAuth();
  const [busy, setBusy] = useState(false);

  async function tryAgain() {
    setBusy(true);
    await retryOpen();
    setBusy(false);
  }

  return { busy, tryAgain };
}
