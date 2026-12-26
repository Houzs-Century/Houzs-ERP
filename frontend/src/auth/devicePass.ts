const KEY = "hz-known-devices";

type Passes = Record<string, string>;

function read(): Passes {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? (v as Passes) : {};
  } catch {
    return {};
  }
}

export function devicePassFor(email: string): string | undefined {
  return read()[email.trim().toLowerCase()];
}

/** Keeps what the server hands a device that signed in, so it is recognised next time. */
export function rememberDevice(res: unknown): void {
  const d = (res as { device?: { email?: string; pass?: string } | null } | null | undefined)?.device;
  if (!d?.email || !d.pass) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), [d.email]: d.pass }));
  } catch {
  }
}
