import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dir = resolve(process.cwd(), "src/mobile");
const files = readdirSync(dir).filter(
  (name) => /\.(tsx?|css)$/.test(name) && !name.includes(".test.") && name !== "MobileLogin.tsx",
);

const LIGHT_FILL = /background(?:-color|Color)?: ?["']?#(?:fff|[ef][0-9a-f]{5})\b/i;
const DARK_TEXT = /(?<![-\w])color: ?["']?#(?:11140f|0c3f39|414539|767b6e)\b/i;

const offenders = (pattern: RegExp) =>
  files.flatMap((name) =>
    readFileSync(resolve(dir, name), "utf8")
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${name}:${i + 1}`] : [])),
  );

describe("phone screens follow dark mode", () => {
  it("reads the phone screens", () => {
    expect(files).toContain("mobile.css");
    expect(files.length).toBeGreaterThan(80);
  });

  it("has no light fill that stays light in dark mode", () => {
    expect(offenders(LIGHT_FILL)).toEqual([]);
  });

  it("has no dark text that stays dark in dark mode", () => {
    expect(offenders(DARK_TEXT)).toEqual([]);
  });

  it("defines every dark-only colour the phone screens name", () => {
    const theme = readFileSync(resolve(process.cwd(), "src/theme.css"), "utf8");
    const used = new Set(
      files.flatMap((name) => readFileSync(resolve(dir, name), "utf8").match(/--hz-dk-[\w-]+/g) ?? []),
    );
    expect([...used].filter((name) => !theme.includes(`${name}:`))).toEqual([]);
  });
});
