import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PrivacyPolicy } from "./PrivacyPolicy";

describe("PrivacyPolicy", () => {
  it("says location is read only while the app is open, and names the AI service", () => {
    render(<PrivacyPolicy />);
    const main = screen.getByRole("main");
    expect(main).toHaveTextContent("Location is not read when the app is closed or in the background");
    expect(main).not.toHaveTextContent("including while the app is in the background");
    expect(main).toHaveTextContent("Anthropic");
    expect(screen.getByRole("link", { name: "Bahasa Malaysia" })).toHaveAttribute("href", expect.stringContaining("houzs-erp.html#ms"));
  });
});
