/** Folders whose change means the server must release again (deploy.yml `backend` filter). */
export const SERVER_PATHS = ["backend", "shared"];

/** True when the live server is at least as new as `sha` for everything the server is built from. */
export function serverCaughtUp({ live, sha, isAncestor, serverChanged }) {
  if (!live) return false;
  if (live === sha || isAncestor(sha, live)) return true;
  return isAncestor(live, sha) && !serverChanged(live, sha);
}
