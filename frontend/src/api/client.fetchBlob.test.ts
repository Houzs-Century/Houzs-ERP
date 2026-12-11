import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../lib/authToken";
import { api } from "./client";

beforeEach(() => {
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(new Blob(["<script>alert(1)</script>"]), {
      status: 200,
      headers: { "Content-Type": "application/octet-stream" },
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("fetchBlob type hint", () => {
  test.each(["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml"])(
    "an uploader-claimed %s stays a download",
    async (hint) => {
      const blob = await api.fetchBlob("/api/mail-center/attachments/1", hint);
      expect(blob.type).toBe("application/octet-stream");
    },
  );

  test.each(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4"])(
    "a viewable %s opens inline",
    async (hint) => {
      const blob = await api.fetchBlob("/api/mail-center/attachments/1", hint);
      expect(blob.type).toBe(hint);
    },
  );
});
