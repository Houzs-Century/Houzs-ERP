import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { samePageOfAnother } from "./mobileRoute";

/**
 * The phone app moves between its own screens without touching the address bar;
 * a computer page inside it moves by address. This keeps the two in step: a new
 * address opens its screen, and Back returns to the screen left behind.
 */
export function useAddressScreens<S extends { t: string }>({ screenHere, home, onArrive, restored }: {
  screenHere: () => S;
  home: S;
  onArrive: () => void;
  restored: S | null;
}) {
  const address = useLocation();
  const navigate = useNavigate();
  const wantsFullPage = (address.state as { fullPage?: boolean } | null)?.fullPage === true;
  const arriving = (): S => (wantsFullPage ? ({ t: "staff-page" } as unknown as S) : screenHere());

  const [screen, setScreen] = useState<S>(() => restored ?? arriving());
  const at = useRef({ key: address.key, path: address.pathname });
  const left = useRef(new Map<string, S>());
  const arrivedWith = useRef(new Map<string, string>());

  useEffect(() => {
    const was = at.current;
    if (was.key === address.key) return;
    at.current = { key: address.key, path: address.pathname };
    left.current.set(was.key, screen);
    const remembered = left.current.get(address.key);
    if (remembered) {
      setScreen(remembered);
      return;
    }
    if (screen.t === "staff-page" && samePageOfAnother(was.path, address.pathname)) {
      left.current.set(address.key, screen);
      return;
    }
    const next = arriving();
    arrivedWith.current.set(address.key, JSON.stringify(next));
    setScreen(next);
    onArrive();
  });

  const historyIndex = (): number => (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const leaveStaffPage = () => {
    if (historyIndex() > 0) navigate(-1);
    else {
      navigate("/", { replace: true });
      setScreen(home);
    }
  };
  const leave = (to: S) => {
    if (arrivedWith.current.get(address.key) === JSON.stringify(screen) && historyIndex() > 0) navigate(-1);
    else setScreen(to);
  };
  const openFullPage = (to: string) => navigate(to, { state: { fullPage: true } });

  return { screen, setScreen, leave, leaveStaffPage, openFullPage };
}
