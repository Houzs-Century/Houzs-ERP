import type { Env } from "../types";
import { timingSafeEqualStr } from "./auth";

type Db = Env["DB"];

export type DevicePass = { email: string; pass: string };

const hex = (bytes: ArrayBuffer | Uint8Array): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

async function sign(passwordHash: string, userId: number, deviceId: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(passwordHash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${userId}.${deviceId}`)));
}

const account = (db: Db, where: "id" | "email", value: number | string) =>
  db
    .prepare(`SELECT id, email, password_hash FROM users WHERE ${where} = ?`)
    .bind(value)
    .first<{ id: number; email: string; password_hash: string | null }>();

/** For a device that just signed in. It is good until that account's password changes. */
export async function devicePassFor(db: Db, userId: number): Promise<DevicePass | null> {
  try {
    const u = await account(db, "id", userId);
    if (!u?.password_hash) return null;
    const deviceId = hex(crypto.getRandomValues(new Uint8Array(16)));
    return { email: u.email.toLowerCase(), pass: `${deviceId}.${await sign(u.password_hash, u.id, deviceId)}` };
  } catch (e) {
    console.warn("[device-pass] not issued", e);
    return null;
  }
}

/** The id of a device that signed in to this account before, or null. */
export async function knownDevice(db: Db, email: string, pass: unknown): Promise<string | null> {
  if (typeof pass !== "string" || !/^[0-9a-f]{32}\.[0-9a-f]{64}$/.test(pass)) return null;
  const [deviceId, mac] = pass.split(".");
  try {
    const u = await account(db, "email", email);
    if (!u?.password_hash) return null;
    return timingSafeEqualStr(mac, await sign(u.password_hash, u.id, deviceId)) ? deviceId : null;
  } catch (e) {
    console.warn("[device-pass] not read", e);
    return null;
  }
}
