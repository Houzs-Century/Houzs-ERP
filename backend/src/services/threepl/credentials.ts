import { generateToken, hashPassword, verifyPassword } from "../auth";

export { hashPassword, verifyPassword };

export const SESSION_HOURS = 12;
export const LINK_HOURS = 72;
export const RESET_LINK_HOURS = 1;
export const MAX_RESET_MAILS_PER_EMAIL = 3;
export const RESET_WINDOW_MINUTES = 60;
export const MAX_FAILS_PER_EMAIL = 5;
export const FAIL_WINDOW_MINUTES = 15;
export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;
export const MAX_EMAIL = 254;

export const newToken = (): string => generateToken(32);

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const normEmail = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");
export const isEmail = (v: string): boolean => v.length <= MAX_EMAIL && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/** Why a password is refused, or null when it may be used. */
export function passwordProblem(password: unknown, email: string): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  if (email && password.trim().toLowerCase() === email) return "The password cannot be your email address.";
  if (/^(.)\1+$/.test(password)) return "Use more than one character.";
  return null;
}

let decoy: Promise<string> | null = null;
/** A hash of a password nobody has, so a refusal costs the same time whether or not the email exists. */
export function decoyHash(): Promise<string> {
  decoy ??= hashPassword(`decoy:${newToken()}`);
  return decoy;
}
