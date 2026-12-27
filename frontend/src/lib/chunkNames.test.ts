// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, describe, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "chunk-names-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function buildWithPage(text: string): Promise<string[]> {
  writeFileSync(join(root, "index.html"), '<script type="module" src="/main.js"></script>');
  writeFileSync(join(root, "main.js"), 'export const shared = (s) => `[${s}]`;\nwindow.open_ = () => import("./page.js").then((m) => m.page());\n');
  writeFileSync(join(root, "page.js"), `import { shared } from "./main.js";\nexport const page = () => shared("${text}");\n`);
  await build({ root, configFile: false, logLevel: "silent", build: { chunkImportMap: true } });
  return readdirSync(join(root, "dist", "assets")).sort();
}

describe("chunk file names", () => {
  it("the app build maps chunk imports through an import map", () => {
    expect(readFileSync(join(__dirname, "..", "..", "vite.config.ts"), "utf8")).toMatch(/^\s*chunkImportMap: true,$/m);
  });

  it("editing a lazy page renames that page and not the chunk that loads it", async () => {
    const before = await buildWithPage("one");
    const after = await buildWithPage("two");
    const renamed = after.filter((f) => !before.includes(f));
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatch(/^page-/);
  }, 60_000);
});
