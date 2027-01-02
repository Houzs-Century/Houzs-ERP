import type { Env } from "../types";
import { upgradeStore } from "./system-upgrade";
import type { KeptCall } from "./kept-calls";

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
  call?: true;
  tries?: number;
  started?: true;
}

export interface HeldItem {
  id: string;
  at: string;
}

export interface FailedItem extends HeldItem {
  why: string;
  body: unknown;
  call: KeptCall | null;
}

/** `retry` false: trying again cannot change the result, a person looks now. `left`: the part that is still to do. */
export type PutBackResult = { finished: true } | { finished: false; why: string; retry: boolean; left?: KeptCall };

/** `calls` null: this box only knows customer answers. */
export interface PutBack {
  refsOf: (body: unknown) => string[];
  apply: (body: unknown, at: string) => Promise<PutBackResult>;
  calls: {
    refsOf: (call: KeptCall) => string[];
    repeatable: (call: KeptCall) => boolean;
    apply: (call: KeptCall, item: HeldItem) => Promise<PutBackResult>;
  } | null;
}

const TRIES = 2;
export const MAYBE_DONE = "The system stopped while it was putting this in. It may be in already, so look first.";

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

export const canKeepAnswers = (env: Env): boolean => holdKeys(env).size > 0;

const aesKey = (bytes: Uint8Array<ArrayBuffer>, use: "encrypt" | "decrypt"): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [use]);

/** One encrypted block: key number (2 bytes), iv (12), data. `name` must be the same when it is opened. */
export async function sealBytes(env: Env, name: string, plain: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const keys = holdKeys(env);
  const newest = Math.max(...keys.keys());
  const bytes = keys.get(newest);
  if (!bytes) throw new Error("no hold key is set");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, await aesKey(bytes, "encrypt"), plain));
  const out = new Uint8Array(14 + data.length);
  out.set([newest >> 8, newest & 255]);
  out.set(iv, 2);
  out.set(data, 14);
  return out;
}

export async function openBytes(env: Env, name: string, sealed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = holdKeys(env).get(sealed[0] * 256 + sealed[1]);
  if (!bytes) throw new Error("the hold key of a kept file is missing");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.slice(2, 14), additionalData: enc.encode(name) }, await aesKey(bytes, "decrypt"), sealed.slice(14),
  );
  return new Uint8Array(plain);
}

const box = (code: string, which: "held" | "failed"): string => upgradeStore(code, `${which}/`);

const sealName = (id: string, call: boolean): string => (call ? `${id}|call` : id);

async function seal(env: Env, id: string, at: string, text: string, call: boolean): Promise<string> {
  const keys = holdKeys(env);
  const newest = Math.max(...keys.keys());
  const bytes = keys.get(newest);
  if (!bytes) throw new Error("no hold key is set");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(sealName(id, call)) }, await aesKey(bytes, "encrypt"), enc.encode(text));
  const sealed: Sealed = { k: newest, at, iv: toBase64(iv), data: toBase64(new Uint8Array(data)), ...(call ? { call: true } : {}) };
  return JSON.stringify(sealed);
}

async function unseal(env: Env, id: string, sealed: Sealed): Promise<unknown> {
  const bytes = holdKeys(env).get(sealed.k);
  if (!bytes) throw new Error(`hold key ${sealed.k} is missing`);
  const text = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(sealed.iv), additionalData: enc.encode(sealName(id, sealed.call === true)) }, await aesKey(bytes, "decrypt"), fromBase64(sealed.data),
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
  const { id, at } = newItem();
  await env.POD_BUCKET.put(box(code, "held") + id, await seal(env, id, at, text, false));
  counted.delete(code);
}

export function newItem(): HeldItem {
  const at = new Date().toISOString();
  return { id: `${at}-${crypto.randomUUID()}`, at };
}

/** Keeps one call in the same box and the same order. Its file, if any, must be stored before. */
export async function holdCall(env: Env, code: string, item: HeldItem, call: KeptCall): Promise<void> {
  await env.POD_BUCKET.put(box(code, "held") + item.id, await seal(env, item.id, item.at, JSON.stringify(call), true));
  counted.delete(code);
}

const filePart = (code: string, id: string, n: number): string => upgradeStore(code, ["files", id, n].join("/"));
const PART_BYTES = 4 * 1024 * 1024;

/** Stores a file in encrypted parts while it arrives, so a big one never has to fit in memory. Null = larger than `most`. */
export async function holdFile(env: Env, code: string, id: string, body: ReadableStream<Uint8Array>, most: number): Promise<{ parts: number; bytes: number } | null> {
  const part = new Uint8Array(PART_BYTES);
  let filled = 0;
  let bytes = 0;
  let parts = 0;
  const store = async () => {
    const name = `${id}|${parts}`;
    await env.POD_BUCKET.put(filePart(code, id, parts), await sealBytes(env, name, part.slice(0, filled)));
    parts += 1;
    filled = 0;
  };
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > most) {
      await reader.cancel();
      await dropFile(env, code, id, parts);
      return null;
    }
    for (let from = 0; from < value.length;) {
      const take = Math.min(PART_BYTES - filled, value.length - from);
      part.set(value.subarray(from, from + take), filled);
      filled += take;
      from += take;
      if (filled === PART_BYTES) await store();
    }
  }
  if (filled > 0) await store();
  return { parts, bytes };
}

export function openFile(env: Env, code: string, id: string, parts: number): ReadableStream<Uint8Array> {
  let n = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (n >= parts) { controller.close(); return; }
      const object = await env.POD_BUCKET.get(filePart(code, id, n));
      if (!object) throw new Error("a part of a kept file is missing");
      controller.enqueue(await openBytes(env, `${id}|${n}`, new Uint8Array(await object.arrayBuffer())));
      n += 1;
    },
  });
}

async function dropFile(env: Env, code: string, id: string, parts: number): Promise<void> {
  if (parts > 0) await env.POD_BUCKET.delete(Array.from({ length: parts }, (_, n) => filePart(code, id, n)));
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

async function keepForNextRound(env: Env, code: string, id: string, sealed: Sealed, tries: number): Promise<void> {
  await env.POD_BUCKET.put(box(code, "held") + id, JSON.stringify({ ...sealed, tries } satisfies Sealed));
}

async function remains(env: Env, id: string, sealed: Sealed, left: KeptCall | undefined): Promise<Sealed> {
  return left ? JSON.parse(await seal(env, id, sealed.at, JSON.stringify(left), true)) as Sealed : sealed;
}

async function setAside(env: Env, code: string, id: string, stored: string, why: string): Promise<void> {
  await env.POD_BUCKET.put(box(code, "failed") + id, JSON.stringify({ sealed: stored, why }));
  await env.POD_BUCKET.delete(box(code, "held") + id);
  console.error(`[system-upgrade] a held answer needs a person: ${why}`);
}

/**
 * Puts the waiting answers back, one at a time and oldest first. An answer leaves the box only when `putBack` has
 * waited for its work and says it finished. One that did not finish stays for one more try in the next round, and
 * later answers about the same document wait behind it; after the second try it goes to the list for a person.
 */
export async function putBackHeld(
  env: Env, code: string, ready: () => Promise<boolean>, putBack: PutBack,
): Promise<{ finished: number; waiting: number; failed: number }> {
  const done = { finished: 0, waiting: 0, failed: 0 };
  const behind = new Set<string>();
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
      const sealed = JSON.parse(stored) as Sealed;
      const opened = await tryUnseal(env, id, sealed);
      const call = opened && sealed.call ? opened.body as KeptCall : null;
      const refs = !opened ? [] : call ? putBack.calls?.refsOf(call) ?? [] : putBack.refsOf(opened.body);
      if (refs.some((ref) => behind.has(ref))) {
        for (const ref of refs) behind.add(ref);
        done.waiting += 1;
        continue;
      }
      const once = call !== null && !(putBack.calls?.repeatable(call) ?? false);
      let result: PutBackResult;
      if (!opened || (call && !putBack.calls)) {
        result = { finished: false, why: "The system could not read this answer.", retry: false };
      } else if (once && sealed.started) {
        result = { finished: false, why: MAYBE_DONE, retry: false };
      } else {
        if (once) await env.POD_BUCKET.put(box(code, "held") + id, JSON.stringify({ ...sealed, started: true } satisfies Sealed));
        try {
          result = call && putBack.calls ? await putBack.calls.apply(call, { id, at: sealed.at }) : await putBack.apply(opened.body, sealed.at);
        } catch {
          result = once ? { finished: false, why: MAYBE_DONE, retry: false } : { finished: false, why: "The system could not save it.", retry: true };
        }
      }
      const tries = (sealed.tries ?? 0) + 1;
      if (result.finished) {
        await env.POD_BUCKET.delete(box(code, "held") + id);
        await dropFile(env, code, id, call?.file?.parts ?? 0);
        done.finished += 1;
      } else if (result.retry && tries < TRIES) {
        await keepForNextRound(env, code, id, await remains(env, id, sealed, result.left), tries);
        for (const ref of refs) behind.add(ref);
        done.waiting += 1;
      } else {
        const { started: _, ...fresh } = await remains(env, id, sealed, result.left);
        await setAside(env, code, id, JSON.stringify(fresh), result.why);
        done.failed += 1;
      }
    }
  } finally {
    counted.delete(code);
    await env.POD_BUCKET.put(leaseKey(code), JSON.stringify({ until: 0 }), { onlyIf: { etagMatches: lease.etag } });
  }
  return done;
}

async function readFailed(env: Env, code: string, id: string): Promise<FailedItem | null> {
  const object = await env.POD_BUCKET.get(box(code, "failed") + id);
  if (!object) return null;
  const { sealed, why } = await object.json<{ sealed: string; why: string }>();
  const inner = JSON.parse(sealed) as Sealed;
  const opened = (await tryUnseal(env, id, inner))?.body ?? null;
  return { id, at: inner.at, why, body: inner.call ? null : opened, call: inner.call ? opened as KeptCall | null : null };
}

/** The answers that need a person, readable, oldest first. */
export async function failedAnswers(env: Env, code: string): Promise<FailedItem[]> {
  const out: FailedItem[] = [];
  for (const id of await listIds(env, box(code, "failed"), 100)) {
    const item = await readFailed(env, code, id);
    if (item) out.push(item);
  }
  return out;
}

/** One answer on the list for a person; null = it is no longer there. */
export async function failedAnswer(env: Env, code: string, id: string): Promise<FailedItem | null> {
  return ITEM_ID.test(id) ? readFailed(env, code, id) : null;
}

const ITEM_ID = /^[0-9T:.Z-]{24}-[0-9a-f-]{36}$/;

/** A person settled it by hand (`again` false), or wants it put back once more (`again` true). */
export async function settleFailed(env: Env, code: string, id: string, again: boolean): Promise<boolean> {
  if (!ITEM_ID.test(id)) return false;
  const object = await env.POD_BUCKET.get(box(code, "failed") + id);
  if (!object) return false;
  const { sealed } = await object.json<{ sealed: string }>();
  if (again) await env.POD_BUCKET.put(box(code, "held") + id, sealed);
  await env.POD_BUCKET.delete(box(code, "failed") + id);
  const inner = JSON.parse(sealed) as Sealed;
  if (!again && inner.call) await dropFile(env, code, id, ((await tryUnseal(env, id, inner))?.body as KeptCall | undefined)?.file?.parts ?? 0);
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
