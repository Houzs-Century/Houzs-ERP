/** Screens go out only behind a released server: the one place that decides it (deploy.yml `screens-gate`). */
export function decideScreenRelease({ changes, serverNeeded, server, screensTests, screensRelease, eventName, override }) {
  const serverReleased =
    changes === "success" && (server === "success" || (server === "skipped" && !serverNeeded));
  const held = (reason) => ({ publish: false, serverReleased, fail: true, reason });

  if (changes !== "success") return held(`the change check did not succeed (${changes})`);

  const hasScreens = screensRelease !== "false";
  const testsPassed = screensTests === "success";

  if (!serverReleased) {
    if (override && eventName === "workflow_dispatch" && hasScreens && testsPassed) {
      return {
        publish: true,
        serverReleased,
        fail: false,
        reason: `the server was NOT released (${server}); screens published anyway because this manual run chose it`,
      };
    }
    return held(`the server was not released (${server}), so the screens are not published`);
  }

  if (!hasScreens) return { publish: false, serverReleased, fail: false, reason: "no new screens to publish" };
  if (!testsPassed) return held(`the screen tests did not succeed (${screensTests})`);

  const reason = server === "success" ? "the server release succeeded" : "the server had nothing to release";
  return { publish: true, serverReleased, fail: false, reason };
}
