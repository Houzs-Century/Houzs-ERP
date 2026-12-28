import fs from "node:fs";
import { decideScreenRelease } from "./lib/release-gate.mjs";

const env = process.env;
const decision = decideScreenRelease({
  changes: env.CHANGES_RESULT ?? "",
  serverNeeded: env.SERVER_CHANGED === "true" || !env.LAST_SERVER_SHA,
  server: env.SERVER_RESULT ?? "",
  screensTests: env.SCREENS_TESTS_RESULT ?? "",
  screensRelease: env.SCREENS_RELEASE ?? "",
  eventName: env.GITHUB_EVENT_NAME ?? "",
  override: env.PUBLISH_WITHOUT_SERVER === "true",
});

const forced = decision.publish && !decision.serverReleased;
const level = decision.fail ? "error" : forced ? "warning" : "notice";
console.log(`::${level} title=Screens ${decision.publish ? "publish" : "not published"}::${decision.reason}`);
if (env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `### Screens: ${decision.publish ? "publish" : "not published"}\n\n${decision.reason}\n`);
}
if (env.GITHUB_OUTPUT) {
  fs.appendFileSync(env.GITHUB_OUTPUT, `publish=${decision.publish}\nserver_released=${decision.serverReleased}\n`);
}
if (decision.fail) process.exit(1);
