import { describe, expect, it } from "vitest";
import { refusalWords } from "./api";

const generic = "That did not work. Try again, and tell IT if it happens again.";

describe("refusalWords", () => {
  it("keeps a sentence in error", () => {
    expect(refusalWords({ error: "That receipt is already saved." })).toBe("That receipt is already saved.");
    expect(refusalWords({ error: "Invalid PIN", reason: "Ask a supervisor." })).toBe("Invalid PIN: Ask a supervisor.");
  });

  it("shows the sentence that comes with a code", () => {
    expect(refusalWords({ error: "validation_error", message: "Choose a branch first." })).toBe("Choose a branch first.");
    expect(refusalWords({ error: "not_found", reason: "This sale is not on the server." })).toBe("This sale is not on the server.");
  });

  it("never shows a code, an empty body or a web page", () => {
    for (const body of [{ error: "not_found" }, null, "<html>502 Bad Gateway</html>"]) expect(refusalWords(body)).toBe(generic);
  });
});
