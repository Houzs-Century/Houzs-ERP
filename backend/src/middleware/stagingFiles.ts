import type { Env } from "../types";

const PREFIX = "staging/";

function ownPrefix(bucket: R2Bucket): R2Bucket {
  const own = (key: string) => PREFIX + key;
  return {
    get: async (key: string, options?: R2GetOptions) => (await bucket.get(own(key), options)) ?? bucket.get(key, options),
    head: async (key: string) => (await bucket.head(own(key))) ?? bucket.head(key),
    put: (key: string, value: Parameters<R2Bucket["put"]>[1], options?: R2PutOptions) => bucket.put(own(key), value, options),
    delete: (keys: string | string[]) => bucket.delete(Array.isArray(keys) ? keys.map(own) : own(keys)),
    list: async (options?: R2ListOptions) => {
      const found = await bucket.list({ ...options, prefix: own(options?.prefix ?? "") });
      return { ...found, objects: found.objects.map((o) => ({ key: o.key.slice(PREFIX.length), size: o.size, uploaded: o.uploaded })) };
    },
  } as unknown as R2Bucket;
}

/** On staging, files are written, listed and deleted under `staging/`, which is also read first. Elsewhere the bindings are handed back untouched. */
export function withStagingFiles(env: Env): Env {
  if (env.SENTRY_ENVIRONMENT !== "staging") return env;
  return {
    ...env,
    POD_BUCKET: ownPrefix(env.POD_BUCKET),
    SO_ITEM_PHOTOS: ownPrefix(env.SO_ITEM_PHOTOS),
    PUBLIC_ASSETS: ownPrefix(env.PUBLIC_ASSETS),
    SLIPS: env.SLIPS && ownPrefix(env.SLIPS),
  };
}
