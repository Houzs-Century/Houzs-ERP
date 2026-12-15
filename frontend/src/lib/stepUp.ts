import type { PromptOptions } from "../hooks/useDialog";

/** The admin's own proof, sent with a change to another member's email or PIN (security audit ERP-02). */
export type StepUpProof = { confirm_password: string; confirm_code?: string };

type Ask = (opts: PromptOptions) => Promise<string | null>;

/** What a 428 `step_up_required` answer asks for next, or null when the error is something else. */
export function stepUpNeed(e: unknown): "password" | "code" | null {
  const err = e as { status?: unknown; rawBody?: unknown } | null;
  if (!err || err.status !== 428 || typeof err.rawBody !== "string") return null;
  try {
    const body = JSON.parse(err.rawBody) as { code?: unknown; needs_code?: unknown };
    if (body.code !== "step_up_required") return null;
    return body.needs_code === true ? "code" : "password";
  } catch {
    return null;
  }
}

/** Ask for the admin's password (and 2FA code when the server wants one), then send. Null when they cancel. */
export async function withStepUp<T>(ask: Ask, send: (proof: StepUpProof) => Promise<T>): Promise<T | null> {
  const password = await ask({
    title: "Confirm it's you",
    message: "Enter your own password to make this change.",
    placeholder: "Your password",
    inputType: "password",
    confirmLabel: "Confirm",
    required: true,
  });
  if (password == null) return null;
  try {
    return await send({ confirm_password: password });
  } catch (e) {
    if (stepUpNeed(e) !== "code") throw e;
    const code = await ask({
      title: "Two-factor code",
      message: "Enter the 6-digit code from your authenticator app.",
      placeholder: "6-digit code",
      inputType: "text",
      confirmLabel: "Confirm",
      required: true,
    });
    if (code == null) return null;
    return await send({ confirm_password: password, confirm_code: code.trim() });
  }
}
