import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { readAuthToken } from "../../lib/authToken";
import { pinPlace } from "../../lib/leaveGuard";
import { clockTime, closesAt, reopensAround, TESTER_LABEL, WORDS } from "./upgradeWords";
import { askUpgrade, dropTesterCode, keepTesterCode, needsClock, nextAskIn, upgradeScreen, type UpgradeAnswer } from "./upgradeState";
import "./systemUpgrade.css";

export const UPGRADE_KEY = ["system-upgrade"];
const TICK_MS = 1_000;
const QUIET_KEYS = ["keydown", "paste"] as const;

function Both({ words, strong = false }: { words: readonly string[]; strong?: boolean }) {
  return (
    <p className={strong ? "hz-upgrade-strong" : undefined}>
      {words[0]}
      <span lang="zh">{words[1]}</span>
    </p>
  );
}

function Tester({ ask }: { ask: () => Promise<UpgradeAnswer | undefined> }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<readonly string[] | null>(null);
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
      <label htmlFor={field}>{TESTER_LABEL}</label>
      <input id={field} type="password" autoComplete="off" autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
      {wrong && <p role="alert" className="hz-upgrade-wrong">{wrong.join(" ")}</p>}
      <button type="submit" disabled={busy}>{busy ? "Checking" : "Enter"}</button>
    </form>
  );
}

function Cover({ answer, now, ask }: { answer: UpgradeAnswer | undefined; now: number; ask: () => Promise<UpgradeAnswer | undefined> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [signedIn] = useState(() => readAuthToken() !== "");
  const [clockIn] = useState(() => document.querySelector("[data-clock-in]") !== null);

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
  const note = [answer?.note.en, answer?.note.zh].filter((line): line is string => !!line);
  return (
    <dialog ref={ref} className="hz-upgrade-cover" aria-labelledby={title}>
      <div className="hz-upgrade-card">
        <h1 id={title} tabIndex={-1}>
          {WORDS.title[0]}
          <span lang="zh">{WORDS.title[1]}</span>
        </h1>
        <Both words={WORDS.text} />
        {note.length > 0 && <p className="hz-upgrade-note">{note.join("\n")}</p>}
        {end !== null && <Both words={end > serverNow ? reopensAround(clockTime(end, serverNow)) : WORDS.late} />}
        {clockIn && <Both strong words={WORDS.clockIn} />}
        {signedIn && <Both strong words={WORDS.typed} />}
        <Tester ask={ask} />
      </div>
    </dialog>
  );
}

function Strip({ words, short, leave }: { words: readonly string[]; short: string | null; leave: (() => void) | null }) {
  const [small, setSmall] = useState(false);
  return (
    <div className="hz-upgrade-strip" data-small={small || undefined}>
      <div role="status">{small ? short : <Both words={words} />}</div>
      {short && <button type="button" onClick={() => setSmall(!small)}>{small ? "Show" : "OK"}</button>}
      {leave && <button type="button" onClick={leave}>Leave testing</button>}
    </div>
  );
}

/** The maintenance strip and cover. It sits beside the app, never around it, so nothing behind it is unmounted or reloaded. */
export function SystemUpgrade() {
  const status = useQuery({
    queryKey: UPGRADE_KEY,
    queryFn: askUpgrade,
    refetchInterval: (query) => nextAskIn(query.state.data),
    refetchOnWindowFocus: "always",
    retry: false,
  });
  const [ticking, setTicking] = useState(false);
  const clock = useQuery({ queryKey: ["system-upgrade-clock"], queryFn: () => Date.now(), refetchInterval: ticking ? TICK_MS : false });
  const answer = status.data;
  const now = Math.max(clock.data ?? 0, answer?.askedAt ?? 0);
  const screen = upgradeScreen(answer, now);
  if (needsClock(screen) !== ticking) setTicking(!ticking);
  const ask = async () => {
    const asked = await status.refetch();
    return asked.isError ? undefined : asked.data;
  };

  if (screen === "covered") return <Cover answer={answer} now={now} ask={ask} />;
  if (screen === "reopened") return readAuthToken() ? <Strip key="reopened" words={WORDS.reopened} short={null} leave={null} /> : null;
  if (screen === "testing") {
    return <Strip key="testing" words={WORDS.testing} short="Testing" leave={() => { dropTesterCode(); void ask(); }} />;
  }
  if (screen === "soon" && answer?.startsAt) {
    const time = clockTime(answer.startsAt, now + answer.clockAhead);
    return <Strip key="soon" words={closesAt(time)} short={`Closes at ${time}`} leave={null} />;
  }
  return null;
}
