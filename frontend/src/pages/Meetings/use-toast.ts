import { useCallback, useEffect, useState } from "react";
import { errorText } from "./kit";

const TOAST_MS = 8000;
const LONG_TOAST_CHARS = 120;
const LONG_TOAST_MS = 14000;

export const errorMessage = (error: unknown): string => errorText(error, "Something went wrong. Please try again.");

export function useToast(): { toast: string | null; flash: (text: string) => void; showError: (error: unknown) => void } {
  const [toast, setToast] = useState<string | null>(null);
  const flash = useCallback((text: string) => setToast(text), []);
  const showError = useCallback((error: unknown) => setToast(errorMessage(error)), []);
  // eslint-disable-next-line houzs/no-imperative-timers -- a toast is a timed message by design; it hides itself after its reading time
  useEffect(() => { if (!toast) return; const timeoutId = setTimeout(() => setToast(null), toast.length > LONG_TOAST_CHARS ? LONG_TOAST_MS : TOAST_MS); return () => clearTimeout(timeoutId); }, [toast]);
  return { toast, flash, showError };
}
