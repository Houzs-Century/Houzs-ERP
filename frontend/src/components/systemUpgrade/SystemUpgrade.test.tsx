import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { writeAuthToken } from "../../lib/authToken";
import { leaveGuardActive } from "../../lib/leaveGuard";
import { correlatedFetch, whenRefused } from "../../lib/requestCorrelation";
import { SystemUpgrade, UPGRADE_KEY } from "./SystemUpgrade";
import { resetUpgradeState, startUpgradeState } from "./upgradeState";

const T0 = Date.parse("2030-03-01T14:00:00.000Z");
const MIN = 60_000;
const SENTENCE = "The system is under maintenance. This press was not accepted. If you already pressed Save before this message, check the list first.";
const iso = (at: number) => new Date(at).toISOString();

let server: "open" | "closed" = "open";
let status: Record<string, unknown> = {};
let saves: ((r: Response) => void)[] = [];
let slowSave = false;
const asked: string[] = [];
const refusal = () => new Response(JSON.stringify({ error: SENTENCE, code: "SYSTEM_UPGRADE" }), { status: 503, headers: { "X-System-Upgrade": "closed" } });
const window_ = (startsAt: number, state: string, changedAt = T0) => ({
  state, changedAt, startsAt: iso(startsAt), serverClosesAt: iso(startsAt + 90_000), expectedEndAt: iso(startsAt + 40 * MIN), note: { en: "", zh: "" }, tester: false,
});

function mount() {
  const client = new QueryClient();
  startUpgradeState(() => void client.refetchQueries({ queryKey: UPGRADE_KEY }, { cancelRefetch: false }));
  return render(<><input aria-label="Remark" /><QueryClientProvider client={client}><SystemUpgrade /></QueryClientProvider></>);
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const cover = () => screen.queryByRole("heading", { name: /Under maintenance/ });

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  resetUpgradeState();
  server = "open";
  status = { state: "open", changedAt: null };
  saves = [];
  slowSave = false;
  asked.length = 0;
  writeAuthToken("made-up-token", false);
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    if (input.endsWith("/api/system-upgrade")) return Promise.resolve(Response.json({ ...status, now: iso(Date.now()), ...(new Headers(init.headers).get("X-Tester-Pass") === "good" ? { tester: true } : {}) }));
    asked.push(`${init.method ?? "GET"} ${input.replace(/^https?:\/\/[^/]+/, "")}`);
    if (server === "closed") return Promise.resolve(refusal());
    if (slowSave && init.method === "POST") return new Promise<Response>((answer) => { saves.push(answer); });
    return Promise.resolve(Response.json({ ok: true }));
  });
});
afterEach(() => {
  whenRefused(null);
  document.cookie = "hz_tester=; Max-Age=0; path=/";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the maintenance screen", () => {
  it("shows nothing while the system is open", async () => {
    mount();
    await pass(1_000);
    expect(cover()).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("warns with the time first, then covers at the start, and keeps what was typed", async () => {
    status = window_(T0 + 5 * MIN, "soon");
    mount();
    fireEvent.change(screen.getByLabelText("Remark"), { target: { value: "half an order" } });
    await pass(1_000);
    expect(screen.getByRole("status")).toHaveTextContent("Save your work now. Maintenance starts at 10:05 pm.");
    expect(screen.getByText("5 min")).toBeTruthy();
    expect(cover()).toBeNull();
    await pass(5 * MIN);
    expect(cover()).not.toBeNull();
    expect(screen.getByText("Back around").parentElement).toHaveTextContent("10:45 pm");
    expect(screen.getByText(/What you typed is still here/)).toBeTruthy();
    expect(leaveGuardActive()).toBe(true);
    status = { state: "open", changedAt: T0 + 20 * MIN };
    await pass(31_000);
    expect(cover()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("The system is open again. Please save your work.");
    expect(screen.getByLabelText("Remark")).toHaveValue("half an order");
    expect(leaveGuardActive()).toBe(false);
    await pass(20_000);
    expect(screen.getByRole("status")).toBeTruthy();
    await pass(12_000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("waits while a save is running, and covers when the server closes at the latest", async () => {
    status = window_(T0 + MIN, "soon");
    slowSave = true;
    mount();
    await pass(50_000);
    void api.post("/api/scm/anything", {}).catch(() => {});
    await pass(20_000);
    expect(saves).toHaveLength(1);
    expect(cover()).toBeNull();
    saves[0](Response.json({ ok: true }));
    await pass(1_500);
    expect(cover()).toBeNull();
    await pass(4_000);
    expect(cover()).not.toBeNull();
  });

  it("covers at serverClosesAt even if a save never answers", async () => {
    status = window_(T0 + 10_000, "soon");
    slowSave = true;
    mount();
    void correlatedFetch("/api/scm/anything", { method: "POST" });
    await pass(95_000);
    expect(cover()).toBeNull();
    await pass(8_000);
    expect(cover()).not.toBeNull();
  });

  it("covers at once on a refusal; the refused read waits and is asked again on reopening", async () => {
    mount();
    await pass(1_000);
    server = "closed";
    const page = api.get("/api/scm/orders");
    await pass(100);
    expect(cover()).not.toBeNull();
    status = window_(T0 - MIN, "closed", T0 + 500);
    await pass(5 * MIN);
    expect(asked.filter((a) => a === "GET /api/scm/orders")).toHaveLength(1);
    server = "open";
    status = { state: "open", changedAt: T0 + 5 * MIN };
    await pass(31_000);
    await expect(page).resolves.toEqual({ ok: true });
  });

  it("a refused save comes back once with the agreed sentence and is not sent again", async () => {
    mount();
    await pass(1_000);
    server = "closed";
    status = window_(T0 - MIN, "closed");
    const saved = api.post("/api/scm/orders", {});
    const refused = expect(saved).rejects.toThrow(SENTENCE);
    await pass(60_000);
    await refused;
    expect(screen.getByText(/Your last press was not accepted/)).toBeTruthy();
    expect(asked.filter((a) => a.startsWith("POST"))).toHaveLength(1);
  });

  it("does not speak of a press when the page sent the refused request by itself", async () => {
    mount();
    await pass(1_000);
    server = "closed";
    status = window_(T0 - MIN, "closed");
    void api.post("/api/presence/heartbeat", {}).catch(() => {});
    await pass(1_000);
    expect(cover()).not.toBeNull();
    expect(screen.queryByText(/Your last press/)).toBeNull();
  });

  it("an old server's open answer does not lift the cover within 20 seconds", async () => {
    mount();
    await pass(1_000);
    server = "closed";
    void api.post("/api/scm/orders", {}).catch(() => {});
    await pass(9_000);
    expect(cover()).not.toBeNull();
  });

  it("Escape does not close the cover, not even for a moment", async () => {
    status = window_(T0 - MIN, "closed");
    mount();
    await pass(100);
    expect(fireEvent.keyDown(screen.getByRole("heading", { name: /Under maintenance/ }), { key: "Escape" })).toBe(false);
  });

  it("asks for the clock-in time on a phone only, and for someone signed in only", async () => {
    const phone = (yes: boolean) => vi.stubGlobal("innerWidth", yes ? 390 : 1280);
    status = window_(T0 - MIN, "closed");
    for (const [onPhone, token, told] of [[false, "made-up-token", false], [true, "", false], [true, "made-up-token", true]] as const) {
      phone(onPhone);
      writeAuthToken(token, false);
      resetUpgradeState();
      const shown = mount();
      await pass(100);
      expect(screen.queryByText("Clocking in or out? Please tell HR your time.") !== null).toBe(told);
      expect(screen.queryByText(/Your last press/)).toBeNull();
      shown.unmount();
    }
  });

  it("has no Chinese, and gives the day when the time is not today", async () => {
    status = { ...window_(T0 - MIN, "closed"), expectedEndAt: iso(T0 + 3 * 60 * MIN), note: { en: "Made-up note", zh: "说明" } };
    mount();
    await pass(100);
    expect(screen.getByText("Made-up note")).toBeTruthy();
    expect(screen.getByText("Back around").parentElement).toContainElement(screen.getByText("Sat 2 Mar"));
    expect(screen.getByText("1:00 am")).toBeTruthy();
    expect(screen.getByText("Houzs ERP").querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/png/);
    expect(document.body.textContent).not.toMatch(/[\u4e00-\u9fff]/);
    await pass(4 * 60 * MIN);
    expect(screen.getByText("It is taking a little longer than expected.")).toBeTruthy();
  });

  it("someone not signed in is not told that their typing is kept", async () => {
    writeAuthToken("", false);
    status = window_(T0 - MIN, "closed");
    mount();
    await pass(100);
    expect(cover()).not.toBeNull();
    expect(screen.queryByText(/What you typed/)).toBeNull();
  });

  it("a tester gets in with the code, sees the bar, and a wrong code is said and forgotten", async () => {
    status = window_(T0 - MIN, "closed");
    mount();
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "Tester" }));
    fireEvent.change(screen.getByLabelText(/Tester code/), { target: { value: "guess" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter" }));
    await pass(100);
    expect(screen.getByRole("alert")).toHaveTextContent("This code does not work for this maintenance.");
    expect(document.cookie).not.toContain("hz_tester=g");
    fireEvent.change(screen.getByLabelText(/Tester code/), { target: { value: "good" } });
    fireEvent.click(screen.getByRole("button", { name: "Enter" }));
    await pass(100);
    expect(cover()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Testing during maintenance. Changes are real.");
  });
});

it("on a computer, windows and drawers over the page start under the line; the side menu stays where it is", () => {
  const css = readFileSync("src/components/systemUpgrade/systemUpgrade.css", "utf8");
  const moved = /hz-upgrade-bar\) (:is\([^{]+) \{ top: 68px; \}/.exec(css)?.[1] ?? "";
  const at = (className: string) => Object.assign(document.createElement("div"), { className }).matches(moved);
  expect(["fixed inset-0 z-50", "fixed inset-y-0 right-0", "fixed right-0 top-0 h-full"].map(at)).toEqual([true, true, true]);
  expect(at("fixed inset-y-0 left-0 lg:relative")).toBe(false);
});

it("a customer on their own page can still write; on any other page there is only the cover", async () => {
  status = window_(T0 - MIN, "closed");
  window.history.replaceState({}, "", `/portal/case/MADE-UP/${"L".repeat(32)}`);
  const first = mount();
  await pass(1_000);
  expect(screen.getByLabelText("Message")).toBeTruthy();
  expect(screen.queryByText(/What you typed/)).toBeNull();
  first.unmount();
  window.history.replaceState({}, "", "/track");
  mount();
  await pass(1_000);
  expect(cover()).not.toBeNull();
  expect(screen.queryByLabelText("Message")).toBeNull();
  window.history.replaceState({}, "", "/");
});

it("words a customer has not sent yet survive the opening: the box stays until the customer closes it", async () => {
  status = window_(T0 - MIN, "closed");
  window.history.replaceState({}, "", `/portal/case/MADE-UP/${"L".repeat(32)}`);
  mount();
  await pass(1_000);
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Made-up words" } });
  status = { state: "open", changedAt: T0 };
  await pass(60_000);
  expect(screen.getByLabelText("Message")).toHaveValue("Made-up words");
  expect(screen.getByRole("heading", { name: "We are open again" })).toBeTruthy();
  expect(cover()).toBeNull();
  expect(screen.getByRole("button", { name: "Close without sending" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await pass(1_000);
  expect(asked).toContain("POST /api/portal/case/comments");
  expect(screen.getByText("Thank you. We have it. There is no need to send it again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await pass(1_000);
  expect(screen.queryByRole("heading")).toBeNull();
  window.history.replaceState({}, "", "/");
});

describe("the line days ahead", () => {
  const DAY = 24 * 60 * MIN;
  const START = T0 + 3 * DAY;
  const plan = (startsAt = START) => ({ state: "open", changedAt: T0, planned: { startsAt: iso(startsAt), expectedEndAt: iso(startsAt + 180 * MIN) }, cancelled: null });
  const line = () => screen.queryByRole("status")?.textContent.replace(/\u00a0/g, " ") ?? null;
  const WORDS_ = "Maintenance on Mon 4 Mar, 10:00 pm to 1:00 am. The system cannot be used then. Please finish your work before it starts.";

  beforeEach(() => { localStorage.removeItem("houzs.maintenanceSeen"); window.history.replaceState({}, "", "/"); });
  afterEach(() => { window.history.replaceState({}, "", "/"); });

  it("tells someone signed in, and OK hides it until the next day and one hour before", async () => {
    status = plan();
    mount();
    await pass(100);
    expect(line()).toBe(WORDS_);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await pass(60 * MIN);
    expect(line()).toBeNull();
    vi.setSystemTime(T0 + DAY);
    await pass(31_000);
    expect(line()).toBe(WORDS_);
    vi.setSystemTime(START - 90 * MIN);
    await pass(31_000);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await pass(5 * MIN);
    expect(line()).toBeNull();
    vi.setSystemTime(START - 59 * MIN);
    await pass(31_000);
    expect(line()).toBe(WORDS_);
  });

  it("a changed time shows again to someone who pressed OK; a cancelled one says so once", async () => {
    status = plan();
    mount();
    await pass(100);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    status = plan(START + 60 * MIN);
    await pass(31_000);
    expect(line()).toContain("11:00 pm to 2:00 am");
    status = { state: "open", changedAt: T0, planned: null, cancelled: { startsAt: iso(START), expectedEndAt: null } };
    await pass(31_000);
    expect(line()).toBe("Maintenance on Mon 4 Mar is cancelled. You can work as usual.");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    vi.setSystemTime(T0 + DAY);
    await pass(31_000);
    expect(line()).toBeNull();
  });

  it("is never on a customer's link, nor shown to someone not signed in", async () => {
    status = plan();
    for (const path of ["/survey/made-up", "/track", "/d/made-up", "/book/made-up"]) {
      window.history.replaceState({}, "", path);
      const shown = mount();
      await pass(100);
      expect(line(), path).toBeNull();
      shown.unmount();
    }
    window.history.replaceState({}, "", "/");
    writeAuthToken("", false);
    mount();
    await pass(100);
    expect(line()).toBeNull();
  });
});
