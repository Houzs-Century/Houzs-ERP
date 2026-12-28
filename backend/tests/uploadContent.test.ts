import { describe, expect, test } from "vitest";
import { Hono } from "hono";
import { fileTypeOf, pictureTypeOf } from "../src/lib/file-content";
import users from "../src/routes/users";

const bytes = (head: number[] | string) =>
  new Uint8Array(typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head);

describe("an upload is judged by its first bytes", () => {
  test.each([
    [[0xff, 0xd8, 0xff, 0xe0], "image/jpeg"],
    [[0x89, 0x50, 0x4e, 0x47], "image/png"],
    ["GIF89a", "image/gif"],
    ["RIFF....WEBPVP8 ", "image/webp"],
    ["\u0000\u0000\u0000\u0018ftypheic", "image/heic"],
    ["\u0000\u0000\u0000\u0018ftypmif1", "image/heif"],
    ["\u0000\u0000\u0000\u0018ftypisom", "video/mp4"],
    ["\u0000\u0000\u0000\u0018ftypqt  ", "video/quicktime"],
    ["%PDF-1.7", "application/pdf"],
    ["PK\u0003\u0004", "application/zip"],
    ["<svg xmlns='http://www.w3.org/2000/svg'/>", null],
    ["<!DOCTYPE html>", null],
    ["", null],
  ])("%j is %s", (head, type) => {
    expect(fileTypeOf(bytes(head as string))).toBe(type);
  });

  test("a video or a document is not a picture", async () => {
    expect(await pictureTypeOf(new Blob(["%PDF-1.7"], { type: "image/png" }))).toBeNull();
    expect(await pictureTypeOf(new Blob([bytes([0xff, 0xd8, 0xff])], { type: "text/html" }))).toBe("image/jpeg");
  });

  function putPicture(body: Uint8Array | string) {
    const stored: string[] = [];
    const app = new Hono();
    app.use("*", async (c: any, next: any) => {
      c.set("user", { id: 7, permissions: [], permissions_set: new Set() });
      await next();
    });
    app.route("/api/users", users);
    const env = {
      POD_BUCKET: { put: async (_k: string, _b: unknown, o: any) => void stored.push(o.httpMetadata.contentType) },
      DB: { prepare: () => ({ bind: () => ({ run: async () => ({ meta: { changes: 1 } }) }) }) },
    };
    return app
      .request("/api/users/me/profile-pic", { method: "PUT", headers: { "Content-Type": "image/png" }, body }, env)
      .then(async (res) => ({ status: res.status, stored, body: await res.json() }));
  }

  test("a profile picture must be a picture, and is stored as what it is", async () => {
    const no = await putPicture("<html></html>");
    expect(no.status).toBe(415);
    expect(no.body).toEqual({ error: "That file is not a picture. Take or choose a photo and try again." });
    expect(no.stored).toEqual([]);
    const yes = await putPicture(bytes([0xff, 0xd8, 0xff, 0xe0]));
    expect(yes.status).toBe(200);
    expect(yes.stored).toEqual(["image/jpeg"]);
  });
});
