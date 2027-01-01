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
const SENTENCE = "The system is under maintenance. This press was not accepted. If you already pressed Save before this message, check the list first. 系统维护中，这次没有接受。如果之前已经按过保存，请先看清单里有没有。";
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
    if (input.endsWith("/api/system-upgrade")) return Promise.resolve(Response.json({ ...status, now: iso(Date.now()), ...(document.cookie.includes("hz_tester=good") ? { tester: true } : {}) }));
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
    expect(screen.getByRole("status")).toHaveTextContent("This system closes for maintenance at 22:05. Please save your work now.");
    expect(cover()).toBeNull();
    await pass(5 * MIN);
    expect(cover()).not.toBeNull();
    expect(screen.getByText(/Expected to reopen around 22:45/)).toBeTruthy();
    expect(screen.getByText(/What you typed is still here/)).toBeTruthy();
    expect(leaveGuardActive()).toBe(true);
    status = { state: "open", changedAt: T0 + 20 * MIN };
    await pass(31_000);
    expect(cover()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("The system is open again. Please save your work.");
    expect(screen.getByLabelText("Remark")).toHaveValue("half an order");
    expect(leaveGuardActive()).toBe(false);
    await pass(7_000);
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
    expect(asked.filter((a) => a.startsWith("POST"))).toHaveLength(1);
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

  it("does not ask for the time on other screens, and does on the clock-in screen", async () => {
    status = window_(T0 - MIN, "closed");
    const first = mount();
    await pass(100);
    expect(screen.queryByText(/Please tell HR your time/)).toBeNull();
    first.unmount();
    resetUpgradeState();
    const screenWithPunch = document.createElement("div");
    screenWithPunch.setAttribute("data-clock-in", "");
    document.body.append(screenWithPunch);
    mount();
    await pass(100);
    expect(screen.getByText(/Please tell HR your time/)).toBeTruthy();
    screenWithPunch.remove();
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
