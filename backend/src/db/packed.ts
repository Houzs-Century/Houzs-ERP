import { Buffer } from "node:buffer";
import { createCipheriv, createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import type { Sql } from "postgres";

/** Not a secret and not security: pgcrypto is Postgres's only built-in compressor, and it wants a key. */
export const PACK_KEY = "houzs-packed-not-a-secret";
export const PACK_OPTIONS = "cipher-algo=aes128, compress-algo=2, compress-level=6, s2k-mode=0";
const KEY = createHash("sha1").update(PACK_KEY).digest().subarray(0, 16);

function packetBody(buf: Buffer, wanted: number): Buffer {
  let i = 0;
  while (i < buf.length) {
    const tag = buf[i++]!;
    let id = tag & 0x3f;
    const parts: Buffer[] = [];
    if (tag & 0x40) {
      for (let more = true; more; ) {
        const l = buf[i++]!;
        let len = l;
        more = l >= 224 && l < 255;
        if (more) len = 1 << (l & 31);
        else if (l === 255) { len = buf.readUInt32BE(i); i += 4; }
        else if (l >= 192) len = ((l - 192) << 8) + buf[i++]! + 192;
        parts.push(buf.subarray(i, i + len));
        i += len;
      }
    } else {
      id >>= 2;
      const size = [1, 2, 4, 0][tag & 3]!;
      const len = size ? buf.readUIntBE(i, size) : buf.length - i;
      i += size;
      parts.push(buf.subarray(i, i + len));
      i += len;
    }
    if (id === wanted) return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }
  throw new Error(`packed: packet ${wanted} missing`);
}

function openMessage(message: Buffer): Buffer {
  const sealed = packetBody(message, 18).subarray(1);
  const ecb = createCipheriv("aes-128-ecb", KEY, Buffer.alloc(0)).setAutoPadding(false);
  const stream = ecb.update(Buffer.concat([Buffer.alloc(16), sealed, Buffer.alloc(-sealed.length & 15)]));
  const plain = Buffer.allocUnsafe(sealed.length);
  for (let i = 0; i < sealed.length; i++) plain[i] = sealed[i]! ^ stream[i]!;
  const end = plain.length - 20;
  if (!createHash("sha1").update(plain.subarray(0, end)).digest().equals(plain.subarray(end))) throw new Error("packed: checksum");
  const squeezed = packetBody(plain.subarray(18, end - 2), 8);
  if (squeezed[0] !== 2) throw new Error("packed: unknown compression");
  const literal = packetBody(inflateSync(squeezed.subarray(1)), 11);
  return literal.subarray(6 + literal[1]!);
}

function openFrames(input: Uint8Array): Buffer[] {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const out: Buffer[] = [];
  for (let i = 0; i < buf.length; ) {
    if (i + 4 > buf.length) throw new Error("packed: cut short");
    const len = buf.readUInt32BE(i);
    i += 4;
    if (len === 0) { out.push(buf.subarray(i)); break; }
    if (i + len > buf.length) throw new Error("packed: cut short");
    out.push(openMessage(buf.subarray(i, i + len)));
    i += len;
  }
  if (out.length === 0) throw new Error("packed: empty");
  return out;
}

/** Text from one or many frames: [4-byte length][message]. Length 0 means the rest is plain text. No answer is ever empty. */
export const unseal = (input: Uint8Array): string => Buffer.concat(openFrames(input)).toString("utf8");

/** The rows scm.packed_rows sent, as the bytes of one JSON array. Each row arrives with a comma in front. */
export function unsealRows(input: Uint8Array): Buffer {
  const answer = Buffer.concat([...openFrames(input), Uint8Array.of(0x5d)]);
  if (answer.length === 1) return Buffer.concat([Uint8Array.of(0x5b), answer]);
  answer[0] = 0x5b;
  return answer;
}

/** A SELECT whose whole result Postgres compresses into one text value. */
export const packedSql = (text: string) => `SELECT encode(int4send(octet_length(m)) || m, 'base64') AS packed FROM (
  SELECT extensions.pgp_sym_encrypt(coalesce(json_agg(q)::text, '[]'), '${PACK_KEY}', '${PACK_OPTIONS}') AS m FROM (${text}
) q) s`;

function openRows<T>(rows: { packed: string }[]): T[] {
  if (!rows[0]) throw new Error("packed: no row");
  return JSON.parse(unseal(Buffer.from(rows[0].packed, "base64"))) as T[];
}

export const isMissingPacker = (e: unknown) => ["42883", "3F000", "42501"].includes(String((e as { code?: unknown } | null)?.code));

/** Runs a list SELECT packed. Without the packer, or with an answer that cannot be opened, the same JSON is read
    uncompressed. Any other database error is thrown: a second run would only repeat it.
    Switched on, values are JSON values: a date column arrives as text and a numeric as a number. */
export async function readPacked<T>(
  text: string,
  packed: boolean,
  run: <R>(sqlText: string) => Promise<R[]>,
): Promise<T[]> {
  if (!packed) return run<T>(text);
  const readPlainJson = async (e: unknown): Promise<T[]> => {
    console.warn(`[packed] served plain: ${String(e).slice(0, 160)}`);
    const [row] = await run<{ json: string }>(`SELECT coalesce(json_agg(q)::text, '[]') AS json FROM (${text}\n) q`);
    return JSON.parse(row!.json) as T[];
  };
  let rows: { packed: string }[];
  try {
    rows = await run<{ packed: string }>(packedSql(text));
  } catch (e) {
    if (!isMissingPacker(e)) throw e;
    return readPlainJson(e);
  }
  try {
    return openRows<T>(rows);
  } catch (e) {
    return readPlainJson(e);
  }
}

/** The switch every packed read obeys. Anything but "on" is today's plain read. */
export const isPackingOn = (env: { DB_PACKED?: string }) => env.DB_PACKED === "on";

/** `readPacked` on a postgres.js client. */
export const packedRows = <T>(sql: Sql, text: string, params: unknown[], packed: boolean): Promise<T[]> =>
  readPacked<T>(text, packed, async <R>(t: string) => [...await sql.unsafe(t, params as never[])] as R[]);
