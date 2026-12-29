import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { UNSAFE_NavigationContext, parsePath, useLocation, type Navigator } from "react-router-dom";
import { useDialog, type DialogAnswer } from "../hooks/useDialog";
import {
  confirmLeaving,
  leaveGuardActive,
  placePinned,
  setLeaveGuardAsker,
  setLeaveGuardBack,
  shouldBlockUnload,
  type LeaveAnswer,
} from "../lib/leaveGuard";
import { historyIndex, leavesPlace } from "../lib/leaveGuardPlace";
import { holdWorkspaceOpenIntent } from "../lib/workspaceTabs";

const STAY: DialogAnswer<LeaveAnswer> = { value: "stay", label: "Stay on this page", look: "quiet" };
const LOSE: DialogAnswer<LeaveAnswer>[] = [STAY, { value: "discard", label: "Leave and discard", look: "danger" }];
/* Owner 2026-12-29: 「拖了后，离开前会问要不要保存下来」. */
const SAVE_FIRST: DialogAnswer<LeaveAnswer>[] = [
  STAY,
  { value: "discard", label: "Leave without saving", look: "quiet" },
  { value: "save", label: "Save and leave", look: "primary" },
];

/**
 * Mounted once, inside the router and the dialog provider. Asks before any way
 * out of a page while a form holds the guard (lib/leaveGuard explains why the
 * navigator is wrapped rather than using `useBlocker`).
 */
export function LeaveGuardBridge() {
  const dialog = useDialog();
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const location = useLocation();
  const here = useRef({ pathname: location.pathname, search: location.search, index: historyIndex() });
  useLayoutEffect(() => {
    here.current = { pathname: location.pathname, search: location.search, index: historyIndex() };
  }, [location]);

  useEffect(() => {
    setLeaveGuardAsker(async ({ typed, moved }) => {
      if (!typed) {
        const answer = await dialog.choose({
          title: "Save where you moved the rows?",
          message: "The rows you moved on this report are not saved. Save them and every company sees the report this way; leave without saving and they go back to where they were.",
          answers: SAVE_FIRST,
        });
        return answer ?? "stay";
      }
      const answer = await dialog.choose({
        title: "Leave without saving?",
        message: moved
          ? "What you typed on this page and the rows you moved have not been saved. If you leave now they are lost."
          : "What you typed on this page has not been saved. If you leave now it is lost.",
        answers: LOSE,
      });
      return answer ?? "stay";
    });
    return () => setLeaveGuardAsker(null);
  }, [dialog]);

  useEffect(() => {
    const nav = navigator as Navigator;
    const { push, replace } = nav;
    const guarded =
      (go: Navigator["push"]): Navigator["push"] =>
      (...args) => {
        const [to] = args;
        const target = typeof to === "string" ? parsePath(to) : to;
        if (!leaveGuardActive() || !leavesPlace(here.current, target)) {
          go(...args);
          return;
        }
        const markOpenAgain = holdWorkspaceOpenIntent();
        void confirmLeaving().then((leave) => {
          if (!leave) return;
          markOpenAgain();
          go(...args);
        });
      };
    nav.push = guarded(push);
    nav.replace = guarded(replace);

    const onPop = (e: PopStateEvent) => {
      if (!leaveGuardActive()) return;
      const from = here.current.index;
      const to = historyIndex();
      if (from === null || to === null || to === from) return;
      if (!placePinned() && !leavesPlace(here.current, window.location)) return;
      e.stopImmediatePropagation();
      const delta = to - from;
      window.history.go(-delta);
      void confirmLeaving().then((leave) => {
        if (leave) window.history.go(delta);
      });
    };
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!shouldBlockUnload()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    setLeaveGuardBack(onPop);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      nav.push = push;
      nav.replace = replace;
      setLeaveGuardBack(null);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [navigator]);

  return null;
}
