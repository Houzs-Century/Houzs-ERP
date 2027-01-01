type Cond = { etagMatches?: string; etagDoesNotMatch?: string };

export function fakeBucket() {
  const files = new Map<string, { text: string; bytes: Uint8Array | null; etag: string }>();
  let n = 0;
  const state = { down: false, reads: 0, writes: 0 };
  const check = () => { if (state.down) throw new Error("file store down"); };
  const bucket = {
    async get(key: string) {
      check();
      state.reads += 1;
      const f = files.get(key);
      return f ? { key, etag: f.etag, text: async () => f.text, json: async () => JSON.parse(f.text) as unknown, arrayBuffer: async () => (f.bytes ?? new TextEncoder().encode(f.text)).slice().buffer } : null;
    },
    async put(key: string, value: string | Uint8Array, options?: { onlyIf?: Cond }) {
      check();
      const f = files.get(key);
      const cond = options?.onlyIf;
      if (cond?.etagMatches !== undefined && f?.etag !== cond.etagMatches) return null;
      if (cond?.etagDoesNotMatch === "*" && f) return null;
      state.writes += 1;
      n += 1;
      files.set(key, { text: typeof value === "string" ? value : "", bytes: typeof value === "string" ? null : value, etag: `e${n}` });
      return { key, etag: `e${n}` };
    },
    async delete(keys: string | string[]) {
      check();
      for (const key of Array.isArray(keys) ? keys : [keys]) files.delete(key);
    },
    async list(options: { prefix?: string; limit?: number }) {
      check();
      const keys = [...files.keys()].filter((k) => k.startsWith(options.prefix ?? "")).sort();
      const objects = keys.slice(0, options.limit ?? 1000).map((key) => ({ key }));
      return { objects, truncated: false };
    },
  };
  return { bucket: bucket as unknown as R2Bucket, files, state };
}
