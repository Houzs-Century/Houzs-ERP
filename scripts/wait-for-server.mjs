import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { SERVER_PATHS, serverCaughtUp } from "./lib/server-caught-up.mjs";

const healthUrl = process.env.HEALTH_URL;
const sha = process.env.GITHUB_SHA;
const limitMinutes = Number(process.env.WAIT_MINUTES || 45);
if (!healthUrl || !sha) {
  console.error("HEALTH_URL and GITHUB_SHA are required");
  process.exit(1);
}

const git = (...args) => spawnSync("git", args, { stdio: "ignore" }).status;
const isAncestor = (a, b) => git("merge-base", "--is-ancestor", a, b) === 0;
const serverChanged = (a, b) => git("diff", "--quiet", a, b, "--", ...SERVER_PATHS) !== 0;

async function liveSha() {
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(20_000) });
    const found = (await res.json()).sha;
    return /^[0-9a-f]{40}$/.test(found) ? found : null;
  } catch {
    return null;
  }
}

const deadline = Date.now() + limitMinutes * 60_000;
for (;;) {
  const live = await liveSha();
  if (live && live !== sha) execFileSync("git", ["fetch", "-q", "origin", "main"], { stdio: "inherit" });
  if (serverCaughtUp({ live, sha, isAncestor, serverChanged })) {
    console.log(`::notice::The server (${live}) is ready for this build.`);
    break;
  }
  if (Date.now() >= deadline) {
    console.error(
      `::error title=Not published::After ${limitMinutes} minutes the server is still not released for ${sha} (it answers ${live ?? "nothing readable"}). Check the Deploy run, then run this workflow again.`,
    );
    process.exit(1);
  }
  console.log(`waiting for the server: it answers ${live ?? "nothing readable"}, this build is ${sha}`);
  await pause(30_000);
}
