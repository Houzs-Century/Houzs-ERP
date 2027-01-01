import type { Env } from "../types";
import { upgradeStore } from "./system-upgrade";

const KEY_BYTES = 32;
const LEASE_MS = 2 * 60_000;
const MOST_PER_RUN = 200;
const COUNTS_KEPT_MS = 30_000;
export const MAX_HELD_BYTES = 64 * 1024;

interface Sealed {
  k: number;
  at: string;
  iv: string;
  data: string;
}

export interface HeldItem {
  id: string;
  at: string;
}

export interface FailedItem extends HeldItem {
  why: string;
  body: unknown;
}

export type PutBack = (body: unknown) => Promise<{ finished: true } | { finished: false; why: string }>;

const enc = new TextEncoder();
const dec = new TextDecoder();

const toBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromBase64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function holdKeys(env: Env): Map<number, Uint8Array<ArrayBuffer>> {
  const keys = new Map<number, Uint8Array<ArrayBuffer>>();
  for (const entry of (env.SYSTEM_UPGRADE_HOLD_KEYS ?? "").split(/[\s,]+/)) {
    const m = /^(\d{1,4}):([A-Za-z0-9+/=]+)$/.exec(entry);
    if (!m) continue;
    try {
      const bytes = fromBase64(m[2]);
      if (bytes.length === KEY_BYTES) keys.set(Number(m[1]), bytes);
    } catch {
      console.error(`[system-upgrade] hold key ${m[1]} is not readable`);
    }
  }
  return keys;
}

const aesKey = (bytes: Uint8Array<ArrayBuffer>, use: "encrypt" | "decrypt"): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [use]);

const box = (code: string, which: "held" | "failed"): string => upgradeStore(code, `${which}/`);

async function seal(env: Env, id: string, at: string, text: string): Promise<string> {
  const keys = holdKeys(env);
  const newest = Math.max(...keys.keys());
  const bytes = keys.get(newest);
  if (!bytes) throw new Error("no hold key is set");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(id) }, await aesKey(bytes, "encrypt"), enc.encode(text));
  const sealed: Sealed = { k: newest, at, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
  return JSON.stringify(sealed);
}

async function unseal(env: Env, id: string, sealed: Sealed): Promise<unknown> {
  const bytes = holdKeys(env).get(sealed.k);
  if (!bytes) throw new Error(`hold key ${sealed.k} is missing`);
  const text = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: enc.encode(id) }, await aesKey(bytes, "decrypt"), fromBase64(sealed.data),
  );
  return JSON.parse(dec.decode(text));
}

async function tryUnseal(env: Env, id: string, sealed: Sealed): Promise<{ body: unknown } | null> {
  try {
    return { body: await unseal(env, id, sealed) };
  } catch (e) {
    console.error("[system-upgrade] a kept answer could not be opened", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Keeps one answer, encrypted, in arrival order. Resolves only once the file store has confirmed the write. */
export async function holdAnswer(env: Env, code: string, text: string): Promise<void> {
  const at = new Date().toISOString();
  const id = `${at}-${crypto.randomUUID()}`;
  await env.POD_BUCKET.put(box(code, "held") + id, await seal(env, id, at, text));
  counted.delete(code);
}

async function listIds(env: Env, prefix: string, limit: number): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const found: R2Objects = await env.POD_BUCKET.list({ prefix, cursor, limit: Math.min(1000, limit - ids.length) });
    ids.push(...found.objects.map((o) => o.key.slice(prefix.length)));
    cursor = found.truncated ? found.cursor : undefined;
  } while (cursor && ids.length < limit);
  return ids.sort();
}

export async function anyHeld(env: Env, code: string): Promise<boolean> {
  return (await listIds(env, box(code, "held"), 1)).length > 0;
}

const counted = new Map<string, { at: number; held: number; failed: number }>();

/** How many answers wait and how many need a person. Counts only, remembered for 30 seconds. */
export async function heldCounts(env: Env, code: string): Promise<{ held: number; failed: number }> {
  const known = counted.get(code);
  if (known && Date.now() - known.at < COUNTS_KEPT_MS) return { held: known.held, failed: known.failed };
  const [held, failed] = await Promise.all([listIds(env, box(code, "held"), 5000), listIds(env, box(code, "failed"), 5000)]);
  counted.set(code, { at: Date.now(), held: held.length, failed: failed.length });
  return { held: held.length, failed: failed.length };
}

const leaseKey = (code: string): string => upgradeStore(code, "putting-back.json");

async function takeLease(env: Env, code: string): Promise<R2Object | null> {
  const object = await env.POD_BUCKET.get(leaseKey(code));
  if (object && (await object.json<{ until: number }>()).until > Date.now()) return null;
  return env.POD_BUCKET.put(leaseKey(code), JSON.stringify({ until: Date.now() + LEASE_MS }), {
    onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
  });
}

async function setAside(env: Env, code: string, id: string, stored: string, why: string): Promise<void> {
  await env.POD_BUCKET.put(box(code, "failed") + id, JSON.stringify({ sealed: stored, why }));
  await env.POD_BUCKET.delete(box(code, "held") + id);
  console.error(`[system-upgrade] a held answer needs a person: ${why}`);
}

/**
 * Puts the waiting answers back, one at a time and oldest first. An answer leaves the box only when `putBack` has
 * waited for its work and says it finished; any other result moves it to the failed list for a person.
 */
export async function putBackHeld(
  env: Env, code: string, ready: () => Promise<boolean>, putBack: PutBack,
): Promise<{ finished: number; failed: number }> {
  const done = { finished: 0, failed: 0 };
  const ids = await listIds(env, box(code, "held"), MOST_PER_RUN);
  if (ids.length === 0 || !(await ready())) return done;
  let lease = await takeLease(env, code);
  if (!lease) return done;
  try {
    for (const id of ids) {
      if (!(await ready())) break;
      const renewed: R2Object | null = await env.POD_BUCKET.put(leaseKey(code), JSON.stringify({ until: Date.now() + LEASE_MS }), { onlyIf: { etagMatches: lease.etag } });
      if (!renewed) return done;
      lease = renewed;
      const object = await env.POD_BUCKET.get(box(code, "held") + id);
      if (!object) continue;
      const stored = await object.text();
      let result: Awaited<ReturnType<PutBack>>;
      try {
        const opened = await tryUnseal(env, id, JSON.parse(stored) as Sealed);
        result = opened ? await putBack(opened.body) : { finished: false, why: "It could not be read with the keys on this server." };
      } catch {
        result = { finished: false, why: "It stopped part-way." };
      }
      if (result.finished) {
        await env.POD_BUCKET.delete(box(code, "held") + id);
        done.finished += 1;
      } else {
        await setAside(env, code, id, stored, result.why);
        done.failed += 1;
      }
    }
  } finally {
    counted.delete(code);
    await env.POD_BUCKET.put(leaseKey(code), JSON.stringify({ until: 0 }), { onlyIf: { etagMatches: lease.etag } });
  }
  return done;
}

/** The answers that need a person, readable, oldest first. */
export async function failedAnswers(env: Env, code: string): Promise<FailedItem[]> {
  const out: FailedItem[] = [];
  for (const id of await listIds(env, box(code, "failed"), 100)) {
    const object = await env.POD_BUCKET.get(box(code, "failed") + id);
    if (!object) continue;
    const { sealed, why } = await object.json<{ sealed: string; why: string }>();
    const inner = JSON.parse(sealed) as Sealed;
    out.push({ id, at: inner.at, why, body: (await tryUnseal(env, id, inner))?.body ?? null });
  }
  return out;
}

const ITEM_ID = /^[0-9T:.Z-]{24}-[0-9a-f-]{36}$/;

/** A person settled it by hand (`again` false), or wants it put back once more (`again` true). */
export async function settleFailed(env: Env, code: string, id: string, again: boolean): Promise<boolean> {
  if (!ITEM_ID.test(id)) return false;
  const object = await env.POD_BUCKET.get(box(code, "failed") + id);
  if (!object) return false;
  if (again) {
    const { sealed } = await object.json<{ sealed: string }>();
    await env.POD_BUCKET.put(box(code, "held") + id, sealed);
  }
  await env.POD_BUCKET.delete(box(code, "failed") + id);
  counted.delete(code);
  return true;
}

const CLOCK_INS = "clock-in/";
const MOST_LINES = 2_000;
let linesWritten = 0;

export interface RefusedClockIn {
  id: string;
  at: string;
  system: string;
  who: string;
}

/** One line for HR: when, which system, and the sign-in reference. Not a clock-in: no photo, no place. */
export async function noteRefusedClockIn(env: Env, code: string, who: string): Promise<void> {
  if (linesWritten >= MOST_LINES) return;
  linesWritten += 1;
  const at = new Date().toISOString();
  await env.POD_BUCKET.put(upgradeStore(code, `${CLOCK_INS}${at}-${crypto.randomUUID()}`), JSON.stringify({ at, system: code, who }));
}

export async function refusedClockIns(env: Env, code: string): Promise<RefusedClockIn[]> {
  const prefix = upgradeStore(code, CLOCK_INS);
  const out: RefusedClockIn[] = [];
  for (const id of await listIds(env, prefix, 500)) {
    const object = await env.POD_BUCKET.get(prefix + id);
    if (object) out.push({ id, ...(await object.json<Omit<RefusedClockIn, "id">>()) });
  }
  return out;
}

export async function clearRefusedClockIns(env: Env, code: string, ids: string[]): Promise<void> {
  const keys = ids.filter((id) => ITEM_ID.test(id)).map((id) => upgradeStore(code, CLOCK_INS + id));
  if (keys.length > 0) await env.POD_BUCKET.delete(keys);
}
