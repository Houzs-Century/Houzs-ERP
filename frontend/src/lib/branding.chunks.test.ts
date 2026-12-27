import { describe, expect, it } from "vitest";
import branding from "./branding.ts?raw";

describe("branding.ts adds no facade chunk an old tab can 404 on", () => {
  it.each(["../api/client", "./activeCompany"])("imports %s statically", (spec) => {
    expect(branding).not.toContain(`import("${spec}")`);
    expect(branding).toContain(`from "${spec}"`);
  });
});
