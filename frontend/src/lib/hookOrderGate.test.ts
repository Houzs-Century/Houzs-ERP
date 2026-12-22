import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONFIG = join(FRONTEND, "oxlint.config.mjs");

function settingFor(source: string, rule: string): string | null {
  const m = new RegExp(String.raw`['"]${rule.replace("/", "\\/")}['"]\s*:\s*['"](\w+)['"]`).exec(source);
  return m ? m[1] : null;
}

describe("react-hooks-js/rules-of-hooks stays enforced", () => {
  const source = readFileSync(CONFIG, "utf8");

  it("has a matcher that actually matches this config", () => {
    expect(settingFor(source, "houzs/no-restricted-syntax")).toBe("off");
  });

  it("keeps rules-of-hooks at error", () => {
    expect(settingFor(source, "react-hooks-js/rules-of-hooks")).toBe("error");
  });

  it("does not let the rule be downgraded to a ratcheted warning", () => {
    expect(settingFor(source, "react-hooks-js/rules-of-hooks")).not.toBe("warn");
  });
});

const HOOKS = "import { useEffect, useId, useMemo } from 'react'; declare function useQueryClient(): number;\n";
const component = (body: string) =>
  `${HOOKS}export function A({ api, map, a }: any) {\n${body}\n}`;

const MISSED_BY_OXLINTS_OWN_RULE = {
  "an argument of an optional call": component("return api?.set(useMemo(() => 1, []));"),
  "an optional index": component("return map?.[useId()];"),
  "a function a hook returns": `${HOOKS}export function useThing() { return () => { const q = useQueryClient(); return q; }; }`,
  "a callback inside an array": component("return [() => { useQueryClient(); }];"),
  "a callback in a conditional": component("return a ? () => { useEffect(() => {}); } : null;"),
};

function hookViolations(files: Record<string, string>): string[] {
  const dir = mkdtempSync(join(tmpdir(), "houzs-hook-gate-"));
  try {
    writeFileSync(
      join(dir, "oxlint.config.mjs"),
      `import app from ${JSON.stringify(pathToFileURL(CONFIG).href)};
const { rules } = app.overrides[0];
const name = Object.keys(rules).find((rule) => rule.endsWith("/rules-of-hooks"));
export default { ...app, options: {}, ignorePatterns: [], overrides: [], rules: { [name]: rules[name] } };`,
    );
    for (const [name, code] of Object.entries(files)) writeFileSync(join(dir, name), code);
    const oxlint = join(FRONTEND, "node_modules", "oxlint", "bin", "oxlint");
    const run = spawnSync(process.execPath, [oxlint, "-c", "oxlint.config.mjs", ".", "-f", "json"], { cwd: dir, encoding: "utf8" });
    const { diagnostics } = JSON.parse(run.stdout) as { diagnostics: { severity: string; filename: string }[] };
    return diagnostics.filter((d) => d.severity === "error").map((d) => d.filename);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("a hook that may not run on each render fails the lint", () => {
  const shapes = Object.entries(MISSED_BY_OXLINTS_OWN_RULE);
  const failed = hookViolations({
    ...Object.fromEntries(shapes.map(([, code], i) => [`shape-${i}.tsx`, code])),
    "valid.tsx": component("const id = useId(); return id;"),
  });

  it.each(shapes.map(([name], i) => [name, `shape-${i}.tsx`]))("%s", (_name, file) => {
    expect(failed).toContain(file);
  });

  it("and a hook at the top level passes", () => {
    expect(failed).not.toContain("valid.tsx");
  });
});
