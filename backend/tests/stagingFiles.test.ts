import { describe, expect, test } from "vitest";
import { withStagingFiles } from "../src/middleware/stagingFiles";
import { soItemPhotoBindings } from "../src/scm/lib/r2";
import worker from "../src/index";

function storage(initial: string[]) {
  const keys = new Set(initial);
  const bucket = {
    get: async (k: string) => (keys.has(k) ? { key: k } : null),
    head: async (k: string) => (keys.has(k) ? { key: k } : null),
    put: async (k: string) => void keys.add(k),
    delete: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => keys.delete(x)),
    list: async ({ prefix }: { prefix: string }) => ({ truncated: false, objects: [...keys].filter((k) => k.startsWith(prefix)).map((key) => ({ key, size: 1, uploaded: new Date(0) })) }),
  };
  return { keys, bucket: bucket as unknown as R2Bucket };
}
const envFor = (name: string | undefined, bucket: R2Bucket) =>
  ({ SENTRY_ENVIRONMENT: name, POD_BUCKET: bucket, SO_ITEM_PHOTOS: bucket, PUBLIC_ASSETS: bucket }) as never as Parameters<typeof withStagingFiles>[0];

describe("files on the staging Worker", () => {
  test.each([undefined, "production", "Staging-like"])("%s gets the very same bindings back", (name) => {
    const env = envFor(name, storage([]).bucket);
    expect(withStagingFiles(env)).toBe(env);
  });

  test("writes and deletes stay under staging/, reads fall back to the plain key", async () => {
    const s = storage(["a.jpg"]);
    const files = withStagingFiles(envFor("staging", s.bucket)).POD_BUCKET;
    expect(await files.get("a.jpg")).toEqual({ key: "a.jpg" });
    await files.put("a.jpg", "new");
    expect(await files.get("a.jpg")).toEqual({ key: "staging/a.jpg" });
    expect(await files.head("a.jpg")).toEqual({ key: "staging/a.jpg" });
    expect((await files.list({ prefix: "a" })).objects.map((o) => o.key)).toEqual(["a.jpg"]);
    await files.delete("a.jpg");
    await files.delete(["a.jpg"]);
    expect([...s.keys]).toEqual(["a.jpg"]);
  });

  test("photos are not handed out as direct storage links there", () => {
    const env = { SO_ITEM_PHOTOS_BUCKET_NAME: "b", R2_ACCESS_KEY_ID: "i", R2_SECRET_ACCESS_KEY: "s", R2_ENDPOINT: "https://e.example" };
    expect(soItemPhotoBindings(env).bucketName).toBe("b");
    expect(() => soItemPhotoBindings({ ...env, SENTRY_ENVIRONMENT: "staging" })).toThrow();
  });

  test("the Worker hands requests the wrapped bindings", () => {
    expect(String(worker.fetch)).toContain("withStagingFiles");
    expect(String(worker.scheduled)).toContain("withStagingFiles");
    expect(String(worker.queue)).toContain("withStagingFiles");
  });
});
