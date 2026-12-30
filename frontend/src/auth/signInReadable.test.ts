import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const source = readFileSync(resolve(__dirname, "AuthScreens.tsx"), "utf8");

it("keeps the small text on the translucent sign-in card in the darker ink", () => {
  expect(source).not.toMatch(/text-\[1[01]px\][^"]*text-ink-muted/);
  const opacity = Number(/border-white\/45 bg-white\/\[([\d.]+)\]/.exec(source)?.[1]);
  expect(opacity).toBeGreaterThanOrEqual(0.8);
});
