declare module "node:buffer" {
  export class Buffer extends Uint8Array {
    static from(data: string, encoding: "base64"): Buffer;
    static from(data: ArrayBufferLike, offset: number, length: number): Buffer;
    static alloc(size: number): Buffer;
    static allocUnsafe(size: number): Buffer;
    static concat(parts: Uint8Array[]): Buffer;
    subarray(start?: number, end?: number): Buffer;
    equals(other: Uint8Array): boolean;
    readUInt32BE(offset: number): number;
    readUIntBE(offset: number, size: number): number;
    toString(encoding?: "utf8"): string;
  }
}
declare module "node:crypto" {
  import type { Buffer } from "node:buffer";
  type Hash = { update(data: string | Uint8Array): Hash; digest(): Buffer };
  type Cipher = { setAutoPadding(on: boolean): Cipher; update(data: Uint8Array): Buffer };
  export function createHash(name: "sha1"): Hash;
  export function createCipheriv(name: "aes-128-ecb", key: Uint8Array, iv: Uint8Array): Cipher;
}
declare module "node:zlib" {
  import type { Buffer } from "node:buffer";
  export function inflateSync(data: Uint8Array): Buffer;
}
