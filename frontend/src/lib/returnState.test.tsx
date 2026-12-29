// How a report stood when a document was opened from it, given back once on the way
// back (owner 2026-12-29: 点开看是什么，然后退回也是退回从哪里打开).
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETURN_STATE_KEY, noteReturn, returnBox, useReturnPlace, useReturnState, useWhenChanged } from "./returnState";

const at = (href: string) => window.history.replaceState(null, "", href);

function Report({ period = "2026-12", late = true, page = "rp" }: { period?: string; late?: boolean; page?: string }) {
  const [view, setView] = useReturnState<"split" | "month">("view", "split");
  const [closed, setClosed] = useReturnState<ReadonlySet<string>>("closed", new Set());
  useReturnPlace(page);
  return (
    <main>
      <button type="button" onClick={() => { setView("month"); setClosed(new Set(["900", "901"])); }}>change</button>
      <p>{view} {[...closed].join(",")}</p>
      {late && <Lines period={period} />}
    </main>
  );
}
function Lines({ period }: { period: string }) {
  const [drill, setDrill] = useReturnState<{ row: string } | null>("drill", null);
  useWhenChanged(period, () => setDrill(null));
  return <div {...returnBox("lines")} data-testid="box"><button type="button" onClick={() => setDrill({ row: "900-P001" })}>open</button><i>{drill?.row ?? "none"}</i></div>;
}
const press = (name: string) => act(() => screen.getByRole("button", { name }).click());
const frames = (n: number) => act(async () => { for (let i = 0; i < n; i += 1) await new Promise((r) => requestAnimationFrame(r)); });
const main = () => document.querySelector("main")!;

beforeEach(() => at("/scm/accounting?tab=rp"));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.useRealTimers();
});

describe("a report opened again by Back", () => {
  it("stands as it was: its view, its groups, the figure open — also in a table that arrives later", () => {
    const first = render(<Report />);
    press("change");
    press("open");
    noteReturn();
    first.unmount();
    at("/scm/payment-vouchers/pv-1");

    at("/scm/accounting?tab=rp");
    const back = render(<Report late={false} />);
    expect(screen.getByText("month 900,901")).toBeTruthy();
    back.rerender(<Report />);
    expect(screen.getByText("900-P001")).toBeTruthy();
  });

  it("once: the next time, at another address, or with nothing noted, it is on its defaults", () => {
    const first = render(<Report />);
    press("change");
    press("open");
    noteReturn();
    first.unmount();

    at("/scm/accounting?tab=bs");
    const other = render(<Report />);
    expect(screen.getByText("split")).toBeTruthy();
    other.unmount();
    at("/scm/accounting?tab=rp");
    render(<Report />).unmount();
    render(<Report />);
    expect(screen.getByText("split")).toBeTruthy();
    expect(screen.getByText("none")).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem(RETURN_STATE_KEY) ?? "{}")).toEqual({});
  });

  it("a figure stays open until the period changes, as before", () => {
    const first = render(<Report />);
    press("open");
    noteReturn();
    first.unmount();
    const back = render(<Report />);
    expect(screen.getByText("900-P001")).toBeTruthy();
    back.rerender(<Report period="2026-11" />);
    expect(screen.getByText("none")).toBeTruthy();
  });

  it("goes stale after thirty minutes, keeps the newest twenty addresses, survives junk", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T06:00:00Z"));
    const first = render(<Report />);
    press("change");
    for (let i = 0; i < 25; i += 1) { at(`/p/${i}`); vi.setSystemTime(new Date(Date.UTC(2026, 11, 29, 6, 0, i))); noteReturn(); }
    first.unmount();
    expect(Object.keys(JSON.parse(sessionStorage.getItem(RETURN_STATE_KEY)!) as object)).toHaveLength(20);
    vi.setSystemTime(new Date("2026-12-29T06:31:00Z"));
    const late = render(<Report />);
    expect(screen.getByText("split")).toBeTruthy();
    late.unmount();
    sessionStorage.setItem(RETURN_STATE_KEY, "not json");
    render(<Report />);
    expect(screen.getByText("split")).toBeTruthy();
  });
});

describe("where it was scrolled", () => {
  const leaveScrolled = () => {
    const first = render(<Report />);
    main().scrollTop = 940;
    screen.getByTestId("box").scrollTop = 310;
    screen.getByTestId("box").scrollLeft = 25;
    noteReturn();
    first.unmount();
  };

  it("the page and the table in it are put back, the table also when it arrives later", async () => {
    leaveScrolled();
    const back = render(<Report late={false} />);
    await frames(3);
    expect(main().scrollTop).toBe(940);
    back.rerender(<Report />);
    await frames(3);
    expect([screen.getByTestId("box").scrollTop, screen.getByTestId("box").scrollLeft]).toEqual([310, 25]);
  });

  it("the document opened starts at its top; a page left by the menu is not touched", () => {
    const frame = document.body.appendChild(document.createElement("main"));
    const Shown = () => { useReturnPlace("rp"); return null; };
    const first = render(<Shown />);
    frame.scrollTop = 940;
    noteReturn();
    first.unmount();
    expect(frame.scrollTop).toBe(0);

    at("/scm/accounting?tab=bs");
    const next = render(<Shown />);
    frame.scrollTop = 500;
    next.unmount();
    expect(frame.scrollTop).toBe(500);
    frame.remove();
  });

  it("the General ledger, opened in the same frame, starts at its top; Back finds the report where it was", async () => {
    const shown = render(<Report />);
    main().scrollTop = 940;
    noteReturn();
    at("/scm/accounting?tab=gl");
    shown.rerender(<Report page="gl" />);
    expect(main().scrollTop).toBe(0);
    main().scrollTop = 60;

    at("/scm/accounting?tab=rp");
    shown.rerender(<Report page="rp" />);
    await frames(3);
    expect(main().scrollTop).toBe(940);
  });

  it("the reader's own scroll wins", async () => {
    leaveScrolled();
    render(<Report />);
    await frames(3);
    act(() => { window.dispatchEvent(new Event("wheel")); });
    main().scrollTop = 100;
    await frames(5);
    expect(main().scrollTop).toBe(100);
  });
});
