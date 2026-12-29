import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PRIVACY_POLICY_URL } from "../lib/privacyPolicy";
import { PrivacyPolicy } from "./PrivacyPolicy";

describe("PrivacyPolicy", () => {
  it("links to the policy the app stores point at, gives its contact, and restates none of it", () => {
    render(<PrivacyPolicy />);
    expect(screen.getByRole("link", { name: "Read the Houzs ERP Privacy Policy" })).toHaveAttribute("href", PRIVACY_POLICY_URL);
    expect(screen.getByRole("link", { name: "it@houzscentury.com" })).toHaveAttribute("href", "mailto:it@houzscentury.com");
    expect(screen.getByRole("main")).not.toHaveTextContent(/location|collect|hello@/i);
  });
});
