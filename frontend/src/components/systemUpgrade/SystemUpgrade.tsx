import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { readAuthToken } from "../../lib/authToken";
import { pinPlace } from "../../lib/leaveGuard";
import { LOGO } from "./upgradeLogo";
import { cancelledOn, clockTime, minutesLeft, oneTime, plannedOn, startsAtWords, SYSTEM_NAME, WORDS } from "./upgradeWords";
import { CustomerBox, customerPage } from "./CustomerBox";
import { noticeSeen, upgradeNotice } from "./upgradeNotice";
import { askUpgrade, dropTesterCode, keepTesterCode, needsClock, nextAskIn, pressRefused, upgradeScreen, type UpgradeAnswer } from "./upgradeState";
import "./systemUpgrade.css";

export const UPGRADE_KEY = ["system-upgrade"];
const TICK_MS = 1_000;
const QUIET_KEYS = ["keydown", "paste"] as const;

function Tester({ ask }: { ask: () => Promise<UpgradeAnswer | undefined> }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const field = useId();

  const enter = async (e: FormEvent) => {
    e.preventDefault();
    const typed = code.trim();
    if (!typed || busy) return;
    setBusy(true);
    setWrong(null);
    keepTesterCode(typed);
    const answer = await ask();
    if (!answer?.tester) {
      dropTesterCode();
      setWrong(answer ? WORDS.wrongCode : WORDS.noAnswer);
    }
    setBusy(false);
  };

  if (!open) return <button type="button" className="hz-upgrade-link" onClick={() => setOpen(true)}>Tester</button>;
  return (
    <form onSubmit={(e) => void enter(e)}>
      <label htmlFor={field}>Tester code</label>
      <input id={field} type="password" autoComplete="off" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
      {wrong && <p role="alert" className="hz-upgrade-wrong">{wrong}</p>}
      <button type="submit" disabled={busy}>{busy ? "Checking" : "Enter"}</button>
    </form>
  );
}

type CoverProps = { answer: UpgradeAnswer | undefined; now: number; ask: () => Promise<UpgradeAnswer | undefined>; openAgain: boolean; onUnsent: (unsent: boolean) => void; onClose: () => void };

function Cover({ answer, now, ask, openAgain, onUnsent, onClose }: CoverProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [signedIn] = useState(() => readAuthToken() !== "");
  const [page] = useState(() => customerPage(window.location.pathname));
  const [unsent, setUnsent] = useState(false);
  const [onPhone] = useState(() => window.innerWidth < 1024);

  useEffect(() => pinPlace(), []);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const show = () => {
      if (dialog.open) return;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- old phone browsers have no showModal
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute("open", "");
    };
    const stay = (e: Event) => { e.preventDefault(); };
    const keep = (e: Event) => {
      e.stopPropagation();
      if (e instanceof KeyboardEvent && e.key === "Escape") e.preventDefault();
    };
    show();
    dialog.querySelector("h1")?.focus();
    dialog.addEventListener("cancel", stay);
    dialog.addEventListener("close", show);
    for (const key of QUIET_KEYS) dialog.addEventListener(key, keep);
    return () => {
      dialog.removeEventListener("cancel", stay);
      dialog.removeEventListener("close", show);
      for (const key of QUIET_KEYS) dialog.removeEventListener(key, keep);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- old phone browsers have no close
      if (dialog.open) dialog.close?.();
    };
  }, []);

  const end = answer?.expectedEndAt ?? null;
  const serverNow = now + (answer?.clockAhead ?? 0);
  const back = end !== null && end > serverNow ? clockTime(end, serverNow) : null;
  const [clock, day] = (back ?? "").split(", ").reverse();
  return (
    <dialog ref={ref} className="hz-upgrade-cover" aria-labelledby={title}>
      <div className="hz-upgrade-name"><img src={LOGO} alt="" />{SYSTEM_NAME}</div>
      <div className="hz-upgrade-main">
        <h1 id={title} tabIndex={-1}>{openAgain ? WORDS.openAgain : WORDS.title}</h1>
        {!openAgain && end !== null && (
          <div className="hz-upgrade-back">
            {back ? <><div>{WORDS.back}</div>{day && <b>{day}</b>}<strong>{clock}</strong></> : WORDS.late}
          </div>
        )}
        {!openAgain && answer?.note && <p className="hz-upgrade-note">{answer.note}</p>}
        {!openAgain && <p>{WORDS.text}</p>}
        {openAgain && unsent && <p role="status">{WORDS.unsent}</p>}
        {signedIn && !page && <p className="hz-upgrade-strong">{WORDS.typed}</p>}
        {signedIn && pressRefused() && <p className="hz-upgrade-strong">{WORDS.refused}</p>}
        {signedIn && onPhone && <p>{WORDS.clockIn}</p>}
        {page && <CustomerBox page={page} open={openAgain} onUnsent={(left) => { setUnsent(left); onUnsent(left); }} />}
      </div>
      {openAgain ? <button type="button" className="hz-upgrade-link" onClick={onClose}>{unsent ? WORDS.closeBox : "Close"}</button> : <Tester ask={ask} />}
    </dialog>
  );
}

type Press = { label: string; go: () => void };

function Bar({ strong, more, press }: { strong: string; more: string | null; press: Press | null }) {
  return (
    <div className="hz-upgrade-bar">
      <div role="status"><strong>{strong}</strong>{more && <> <span>{more}</span></>}</div>
      {press && <button type="button" onClick={press.go}>{press.label}</button>}
    </div>
  );
}

function SoonBar({ startsAt, now }: { startsAt: number; now: number }) {
  return (
    <div className="hz-upgrade-bar" data-soon>
      <div role="status"><strong>{WORDS.save}</strong> <span>{oneTime(startsAtWords(clockTime(startsAt, now)))}</span></div>
      <div className="hz-upgrade-left">{minutesLeft(startsAt - now)}</div>
    </div>
  );
}

/** The maintenance lines and cover. It sits beside the app, never around it, so nothing behind it is unmounted or reloaded. */
export function SystemUpgrade() {
  const status = useQuery({
    queryKey: UPGRADE_KEY,
    queryFn: askUpgrade,
    refetchInterval: (query) => nextAskIn(query.state.data),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const [ticking, setTicking] = useState(false);
  const [, setSeen] = useState(0);
  const [unsentAtOpening, setUnsentAtOpening] = useState(false);
  const clock = useQuery({ queryKey: ["system-upgrade-clock"], queryFn: () => Date.now(), refetchInterval: ticking ? TICK_MS : false });
  const answer = status.data;
  const now = Math.max(clock.data ?? 0, answer?.askedAt ?? 0);
  const screen = upgradeScreen(answer, now);
  if (needsClock(screen) !== ticking) setTicking(!ticking);
  const ask = async () => {
    const asked = await status.refetch();
    return asked.isError ? undefined : asked.data;
  };

  const covered = screen === "covered";
  if (covered || unsentAtOpening) {
    return <Cover answer={answer} now={now} ask={ask} openAgain={!covered} onUnsent={(unsent) => { if (covered) setUnsentAtOpening(unsent); }} onClose={() => { setUnsentAtOpening(false); }} />;
  }
  if (screen === "reopened") return readAuthToken() ? <Bar key="reopened" strong={WORDS.reopened} more={null} press={null} /> : null;
  if (screen === "testing") {
    return <Bar key="testing" strong={WORDS.testing} more={null} press={{ label: "Leave testing", go: () => { dropTesterCode(); void ask(); } }} />;
  }
  const serverNow = now + (answer?.clockAhead ?? 0);
  if (screen === "soon" && answer?.startsAt) return <SoonBar startsAt={answer.startsAt} now={serverNow} />;
  const notice = upgradeNotice(answer, serverNow);
  if (!notice) return null;
  const planned = notice.kind === "planned";
  return (
    <Bar
      key={notice.key}
      strong={oneTime(planned ? plannedOn(notice.startsAt, notice.endsAt) : cancelledOn(notice.startsAt))}
      more={planned ? WORDS.prepare : WORDS.workOn}
      press={{ label: "OK", go: () => { noticeSeen(notice, serverNow); setSeen(serverNow); } }}
    />
  );
}
