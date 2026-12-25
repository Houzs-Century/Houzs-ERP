import fs from "node:fs";
import path from "node:path";
import { decidePause } from "./lib/watchdog-pause.mjs";

const env = process.env;
const value = env.PAUSE_UNTIL ?? "";
const seenFile = env.FIRST_SEEN_FILE || ".watchdog-pause/first-seen";
const now = Date.now();

let firstSeen = null;
try {
  const stored = Number(fs.readFileSync(seenFile, "utf8"));
  if (stored > 0 && stored <= now) firstSeen = stored;
} catch {
  firstSeen = null;
}
if (value.trim() && firstSeen === null) {
  fs.mkdirSync(path.dirname(seenFile), { recursive: true });
  fs.writeFileSync(seenFile, String(now));
}

const { paused, until, problem } = decidePause({ value, firstSeen, now });
const shown = JSON.stringify(value.trim());
let line = null;
if (paused) {
  line = `Deploy watchdog PAUSED by DEPLOY_WATCHDOG_PAUSE_UNTIL=${shown} until ${new Date(until).toISOString()}. Nothing is redeployed.`;
  console.log(`::warning title=Watchdog paused::${line}`);
} else if (problem) {
  line = `DEPLOY_WATCHDOG_PAUSE_UNTIL=${shown} is ${problem}. The watchdog is NOT paused.`;
  console.log(`::warning title=Pause value not read::${line}`);
} else if (until !== null) {
  console.log(`The pause set by DEPLOY_WATCHDOG_PAUSE_UNTIL=${shown} ended ${new Date(until).toISOString()}.`);
}
if (line && env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `paused=${paused}\n`);
