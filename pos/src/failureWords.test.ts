import { describe, expect, it } from "vitest";
import { failureWords } from "./failureWords";

describe("failureWords", () => {
  it("words a lost connection and a bare status", () => {
    expect(failureWords(new TypeError("Failed to fetch"), "x")).toMatch(/No connection/);
    expect(failureWords(new Error("HTTP 500"), "x")).toMatch(/could not answer/);
  });
  it("keeps the server's own sentence", () => {
    expect(failureWords(new Error("Wrong password"), "x")).toBe("Wrong password");
    expect(failureWords("?", "Setup failed")).toBe("Setup failed");
  });
});
