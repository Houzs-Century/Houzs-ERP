import { describe, expect, test } from "vitest";
import { emailProblem } from "../src/services/email";

describe("why an email did not go, in plain words", () => {
  test("nothing to say when it went", () => {
    expect(emailProblem({ status: "sent" })).toBeNull();
  });

  test.each([
    ["error", 'resend 429: {"name":"monthly_quota_exceeded","message":"..."}', /limit is used up/],
    ["error", 'resend 429: {"name":"daily_quota_exceeded","message":"..."}', /limit is used up/],
    ["skipped", "channel disabled", /switched off in Settings, Email/],
    ["skipped", "missing or invalid recipient", /not a complete email address/],
    ["skipped", "RESEND_API_KEY not configured", /not set up/],
    ["error", "resend 422: something the provider wrote", /did not accept it/],
  ] as const)("%s / %s", (status, reason, words) => {
    const said = emailProblem({ status, reason });
    expect(said).toMatch(words);
    expect(said).not.toMatch(/resend|quota|_|\d{3}/i);
  });
});
