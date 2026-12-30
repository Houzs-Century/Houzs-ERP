// One changed page must not rename the whole app. A program file is named after its content and the files it names, so a
// shared file that names the pages passes every change on: until 30 Dec 2026 one changed word renamed 733 of 991 files
// and everybody downloaded them again after each release. Run after a build: node scripts/check-release-renames.mjs [dist]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MOST_RENAMED = 25;

/** For each file, how many files get a new name when its content changes (itself included). */
export function renamedByEach(files) {
  const names = new Set(Object.keys(files));
  const usedBy = new Map([...names].map((name) => [name, new Set()]));
  for (const [name, code] of Object.entries(files)) {
    for (const [, used] of code.matchAll(/(?:from|import)\s*\(?\s*["'`]\.\/([\w.-]+\.js)["'`]/g)) {
      if (names.has(used) && used !== name) usedBy.get(used).add(name);
    }
  }
  return [...names].map((name) => {
    const renamed = new Set([name]);
    for (const each of renamed) for (const user of usedBy.get(each)) renamed.add(user);
    return { name, renamed: renamed.size };
  });
}

/** Half of all files rename this many or fewer. */
export function median(counts) {
  const sorted = [...counts].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.join(process.argv[2] ?? "dist", "assets3");
  const files = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(path.join(dir, f), "utf8")]));
  const counts = renamedByEach(files);
  const typical = median(counts.map((c) => c.renamed));
  console.log(`[release-renames] ${counts.length} files; a change to a typical one renames ${typical} (at most ${MOST_RENAMED}).`);
  if (counts.length === 0 || typical > MOST_RENAMED) {
    const hubs = counts.sort((a, b) => b.renamed - a.renamed).slice(0, 5).map((c) => `  ${c.renamed}  ${c.name}`);
    console.error(`[release-renames] FAILED. A file that many pages use names the pages. Shared code asks src/lib/pageTable.ts for them.\n${hubs.join("\n")}`);
    process.exit(1);
  }
}
