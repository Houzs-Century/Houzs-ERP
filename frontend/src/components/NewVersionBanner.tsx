import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { useVersionCheck } from "../hooks/useVersionCheck";
import { useNewVersionOnPageChange } from "../hooks/useNewVersionOnPageChange";
import { useDialogOptional } from "../hooks/useDialog";
import { chunkFailureSnapshot, subscribeChunkFailure } from "../lib/staleBuild";
import type { VersionBar } from "./VersionBar";

const fetchBar = () => import("./VersionBar");

/**
 * NewVersionBanner — a non-blocking "this tab is behind the deploy" prompt.
 *
 * It has TWO triggers, and they are not the same event:
 *   • useVersionCheck — a poll noticed a newer build is live. Nothing has broken
 *     yet; this is the pre-warning.
 *   • lib/staleBuild — a dynamic import ALREADY failed. Something the operator
 *     clicked did not work, and every one of the 55 `await import()` handlers
 *     (print a PO, export a grid) fails silently into a toast with no way out
 *     but this. See that file's header for why one listener covers all of them.
 * The second one gets stronger copy, because the operator is not being offered
 * an upgrade — they are being told why the button they pressed did nothing.
 *
 * MOUNTED ONCE, in main.tsx's RootApp, NOT in App.tsx. AuthGate renders
 * MobileApp INSTEAD of App, so a mount inside App() reached the desktop shell
 * only and every mobile screen got no warning at all — half the product, and the
 * half used in the field. Mounting beside AuthGate covers both surfaces from one
 * site. It stays OUTSIDE the public surfaces (survey, portal, reset) on purpose:
 * those are single-screen flows, and there is no reason to poll on them.
 *
 * The banner itself reloads only on a click, and asks first when work would be
 * lost. A tab two hours old also takes the new version by itself when the person
 * is free (hooks/useNewVersionOnPageChange.ts). (The other automatic reload in
 * this area is lib/chunkActionRecovery.ts, for a PRINT with no unsaved work on
 * screen; when it declines, this banner is what the operator gets, and its
 * button reopens that print after the reload.)
 *
 * The bar itself (VersionBar.tsx) is fetched as the app starts and held, so it
 * is already here when a later file is missing. A browser may not fetch a failed
 * file again, so a missed bar or moments file gets a plain message built in here.
 *
 * useLocation is read HERE and not in App(): App creates the element tree for
 * 137 lazy routes on every render, and subscribing it to the location would
 * re-run all of that on every navigation. This banner is a leaf, so the
 * subscription costs one re-render of one pill. On the phone layout most screens
 * change without changing the address, so the page-change moment rarely fires
 * there; the other two moments do.
 *
 * `loadBar` is for tests: a fetch that fails, without a mocked module.
 */
export function NewVersionBanner({ loadBar = fetchBar }: { loadBar?: typeof fetchBar }) {
  const { pathname } = useLocation();
  const { updateReady, version } = useVersionCheck({ routeKey: pathname });
  const momentsMissed = useNewVersionOnPageChange({ updateReady, version, pathname });
  const dialog = useDialogOptional();
  const chunkFailed = useSyncExternalStore(
    subscribeChunkFailure,
    chunkFailureSnapshot,
    chunkFailureSnapshot,
  );
  const [Bar, setBar] = useState<typeof VersionBar | null>(null);
  const [barMissed, setBarMissed] = useState(false);
  useEffect(() => {
    if (Bar) return;
    void loadBar().then((m) => { setBar(() => m.VersionBar); }).catch(() => { setBarMissed(true); });
  }, [Bar, loadBar, updateReady, version, pathname, chunkFailed]);
  if (updateReady && ((barMissed && !Bar) || (momentsMissed && !(chunkFailed && Bar)))) {
    const refresh = () => {
      void import("../lib/askBeforeReload").then((m) => m.askThenReload(dialog)).catch(async () => {
        if (await dialog?.confirm({ title: "Reload now?", message: "Anything not saved will be lost." })) window.location.reload();
      });
    };
    return (
      <div role="status" data-update-bar="plain">
        <span>A newer version is ready.</span>
        <button type="button" onClick={refresh}>Refresh</button>
      </div>
    );
  }
  return Bar && <Bar updateReady={updateReady} version={version} chunkFailed={chunkFailed} />;
}
