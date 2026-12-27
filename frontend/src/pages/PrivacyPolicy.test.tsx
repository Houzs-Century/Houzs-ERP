import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PrivacyPolicy } from "./PrivacyPolicy";

describe("PrivacyPolicy", () => {
  it("says location is read only while the app is open, and names the AI service", () => {
    const { container } = render(<PrivacyPolicy />);
    const text = container.textContent ?? "";
    expect(text).toContain("Location is not read when the app is closed or in the background");
    expect(text).not.toContain("including while the app is in the background");
    expect(text).toContain("Anthropic");
    expect(screen.getByRole("link", { name: "Bahasa Malaysia" })).toHaveAttribute("href", expect.stringContaining("houzs-erp.html#ms"));
  });
});
