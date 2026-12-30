import { describe, expect, it } from "vitest";
import { humanizeError } from "../src/index";

const SENT_AGAIN_BY_SCREENS = /briefly unavailable|warming up|try again in a moment/i;

describe("a database connection lost part-way through a request", () => {
  const LOST = new Error("write CONNECTION_CLOSED");

  it.each(["POST", "PUT", "PATCH", "DELETE"])("tells a %s to check first, in words no screen sends again by itself", (method) => {
    const answer = humanizeError(LOST, method);
    expect(answer.status).toBe(503);
    expect(answer.message).toMatch(/may not have gone through/);
    expect(answer.message).not.toMatch(SENT_AGAIN_BY_SCREENS);
  });

  it("still has a read asked again", () => {
    expect(humanizeError(LOST, "GET")).toMatchObject({ status: 503, message: expect.stringMatching(SENT_AGAIN_BY_SCREENS) });
  });
});
