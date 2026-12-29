import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { DialogProvider } from "../hooks/useDialog";
import { useFormTouched, useLeaveGuard, useSaveOnLeave } from "../hooks/useLeaveGuard";
import { FormTouchScope } from "./FormTouchScope";
import { LeaveGuardBridge } from "./LeaveGuardBridge";
import { allowNextUnload, leaveGuardActive, listenForBackFirst, resetLeaveGuardForTests } from "../lib/leaveGuard";
import { hasUnsavedWork } from "../lib/unsavedWork";
import { markWorkspaceOpenIntent, recordWorkspaceVisit, resetWorkspaceTabsForTests } from "../lib/workspaceTabs";
import { returnToWorkspaceOpener } from "../lib/useWorkspaceOpener";

function NewOrderForm() {
  const navigate = useNavigate();
  const { touched, markTouched } = useFormTouched();
  const { allowLeave } = useLeaveGuard(touched, null);
  const [name, setName] = useState("");
  return (
    <FormTouchScope onTouch={markTouched}>
      <h1>New order</h1>
      <input aria-label="Customer" value={name} onChange={(e) => setName(e.target.value)} />
      <ul role="listbox">
        <li role="option" aria-selected={false}>Sofa</li>
      </ul>
      <button
        type="button"
        onClick={() => {
          allowLeave();
          navigate("/orders/1");
        }}
      >
        Save
      </button>
      <button type="button" onClick={() => navigate("/orders/new?step=2")}>
        Next step
      </button>
      <Link to="/orders">Orders list</Link>
    </FormTouchScope>
  );
}

function renderApp(start = "/orders/new") {
  window.history.replaceState(null, "", "/orders");
  window.history.pushState(null, "", start);
  return render(
    <BrowserRouter>
      <DialogProvider>
        <Routes>
          <Route path="/orders" element={<><h1>Orders list page</h1><Link to="/orders/new">New</Link></>} />
          <Route path="/orders/new" element={<NewOrderForm />} />
          <Route path="/orders/:id" element={<h1>Saved order page</h1>} />
        </Routes>
        <LeaveGuardBridge />
      </DialogProvider>
    </BrowserRouter>,
  );
}

const dialogTitle = () => screen.queryByText("Leave without saving?");

function runBackListenersInTheOrderAddedDrawingBetweenThemAsChromeDoes() {
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  const drawing = new Map<EventListenerOrEventListenerObject, EventListener>();
  window.addEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type !== "popstate" || typeof fn !== "function") {
      add(type, fn, opts);
      return;
    }
    const draws: EventListener = (e) => flushSync(() => fn(e));
    drawing.set(fn, draws);
    add(type, draws);
  };
  window.removeEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) =>
    remove(type, drawing.get(fn) ?? fn, drawing.has(fn) ? false : opts);
}

beforeAll(() => {
  runBackListenersInTheOrderAddedDrawingBetweenThemAsChromeDoes();
  listenForBackFirst();
});

beforeEach(() => resetLeaveGuardForTests());
afterEach(() => {
  cleanup();
  resetLeaveGuardForTests();
  vi.useRealTimers();
});

function Report() {
  useLeaveGuard(true, null);
  return <Link to="/orders/7" onClick={() => markWorkspaceOpenIntent(true)}>Order 7</Link>;
}
function Visits() {
  const { pathname, search } = useLocation();
  useEffect(() => recordWorkspaceVisit(pathname, search), [pathname, search]);
  return null;
}

describe("a document opened from a page with unsaved typing", () => {
  it("has a tab of its own however long the question stood, and its Back returns to that page (owner 2026-12-29: 退回也是退回从哪里打开)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T03:00:00Z") });
    sessionStorage.clear();
    resetWorkspaceTabsForTests();
    window.history.replaceState(null, "", "/report?view=month");
    render(
      <BrowserRouter>
        <DialogProvider>
          <Visits />
          <Routes>
            <Route path="/report" element={<Report />} />
            <Route path="/orders/:id" element={<h1>Order page</h1>} />
          </Routes>
          <LeaveGuardBridge />
        </DialogProvider>
      </BrowserRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Order 7" }));
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    vi.setSystemTime(new Date("2026-12-29T03:00:20Z"));
    fireEvent.click(screen.getByRole("button", { name: "Leave and discard" }));
    await waitFor(() => expect(screen.getByText("Order page")).toBeTruthy());
    expect(returnToWorkspaceOpener()).toBe("/report?view=month");
  });
});

describe("leaving a report with rows moved (owner 2026-12-29: 「拖了后，离开前会问要不要保存下来」)", () => {
  const save = vi.fn(async () => true);
  const discard = vi.fn();
  function MovedRows({ typing }: { typing: boolean }) {
    useSaveOnLeave(true, ["tab"], { save, discard });
    useLeaveGuard(typing, null);
    return (
      <>
        <h1>The P&amp;L</h1>
        <Link to="/orders">Orders list</Link>
        <Link to="/report?tab=bs&from=2026-11">Balance Sheet</Link>
        <Link to="/report?tab=pl&from=2026-12">December</Link>
      </>
    );
  }
  const openReport = (typing = false) => {
    window.history.replaceState(null, "", "/report?tab=pl&from=2026-11");
    render(
      <BrowserRouter>
        <DialogProvider>
          <Routes>
            <Route path="/report" element={<MovedRows typing={typing} />} />
            <Route path="/orders" element={<h1>Orders list page</h1>} />
          </Routes>
          <LeaveGuardBridge />
        </DialogProvider>
      </BrowserRouter>,
    );
  };
  const asked = () => screen.queryByText("Save where you moved the rows?");
  const pick = (link: string) => fireEvent.click(screen.getByRole("link", { name: link }));
  const answer = async (name: string) => {
    await waitFor(() => expect(asked()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name }));
  };
  beforeEach(() => {
    save.mockReset().mockResolvedValue(true);
    discard.mockReset();
  });

  it("Save and leave: saved, then on to where the person was going", async () => {
    openReport();
    pick("Orders list");
    await answer("Save and leave");
    await waitFor(() => expect(screen.getByText("Orders list page")).toBeTruthy());
    expect([save.mock.calls.length, discard.mock.calls.length]).toEqual([1, 0]);
  });

  it("a save that is refused keeps the person on the report", async () => {
    save.mockResolvedValue(false);
    openReport();
    pick("Orders list");
    await answer("Save and leave");
    await waitFor(() => expect(asked()).toBeNull());
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByText("The P&L")).toBeTruthy();
    expect(leaveGuardActive()).toBe(true);
  });

  it("Leave without saving: the rows go back and nothing is saved", async () => {
    openReport();
    pick("Orders list");
    await answer("Leave without saving");
    await waitFor(() => expect(screen.getByText("Orders list page")).toBeTruthy());
    expect([save.mock.calls.length, discard.mock.calls.length]).toEqual([0, 1]);
  });

  it("Stay on this page, or Esc: neither", async () => {
    openReport();
    pick("Orders list");
    await answer("Stay on this page");
    await waitFor(() => expect(asked()).toBeNull());
    pick("Orders list");
    await waitFor(() => expect(asked()).toBeTruthy());
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(asked()).toBeNull());
    expect(screen.getByText("The P&L")).toBeTruthy();
    expect([save.mock.calls.length, discard.mock.calls.length]).toEqual([0, 0]);
  });

  it("another report on the same address asks; other dates of this one do not", async () => {
    openReport();
    pick("December");
    expect(window.location.search).toBe("?tab=pl&from=2026-12");
    expect(asked()).toBeNull();
    pick("Balance Sheet");
    await answer("Leave without saving");
    await waitFor(() => expect(window.location.search).toBe("?tab=bs&from=2026-11"));
  });

  it("with something typed as well, which leaving loses, it asks as for a form and says both", async () => {
    openReport(true);
    pick("Orders list");
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    expect(screen.getByText(/What you typed on this page and the rows you moved have not been saved/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save and leave" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave and discard" }));
    await waitFor(() => expect(screen.getByText("Orders list page")).toBeTruthy());
    expect([save.mock.calls.length, discard.mock.calls.length]).toEqual([0, 1]);
  });
});

describe("leaving a form with unsaved typing", () => {
  it("an untouched form leaves without asking", () => {
    renderApp();
    fireEvent.click(screen.getByRole("link", { name: "Orders list" }));
    expect(screen.getByText("Orders list page")).toBeTruthy();
    expect(dialogTitle()).toBeNull();
  });

  it("typing arms the guard; a link asks, and Stay keeps the form and the typing", async () => {
    renderApp();
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    expect(leaveGuardActive()).toBe(true);
    expect(hasUnsavedWork({ pathname: "/x", search: "" })).toBe(true);
    fireEvent.click(screen.getByRole("link", { name: "Orders list" }));
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => expect(dialogTitle()).toBeNull());
    expect(screen.getByText("New order")).toBeTruthy();
    expect((screen.getByLabelText("Customer") as HTMLInputElement).value).toBe("Tan");
  });

  it("Leave and discard goes where the person clicked, asked once", async () => {
    renderApp();
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    fireEvent.click(screen.getByRole("link", { name: "Orders list" }));
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Leave and discard" }));
    await waitFor(() => expect(screen.getByText("Orders list page")).toBeTruthy());
    expect(dialogTitle()).toBeNull();
    expect(leaveGuardActive()).toBe(false);
  });

  it("picking an option from a list counts as touching the form", () => {
    renderApp();
    fireEvent.mouseDown(screen.getByRole("option", { name: "Sofa" }));
    expect(leaveGuardActive()).toBe(true);
  });

  it("a successful save goes to the saved document with no prompt", () => {
    renderApp();
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Saved order page")).toBeTruthy();
    expect(dialogTitle()).toBeNull();
  });

  it("a query-string move on the same page is not leaving", () => {
    renderApp();
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    fireEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(window.location.search).toBe("?step=2");
    expect(dialogTitle()).toBeNull();
  });

  it("the browser's Back asks first and stays on the form when refused", async () => {
    renderApp("/orders");
    fireEvent.click(screen.getByRole("link", { name: "New" }));
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));
    await waitFor(() => expect(window.location.pathname).toBe("/orders/new"));
    expect((screen.getByLabelText("Customer") as HTMLInputElement).value).toBe("Tan");
  });

  it("the browser's Back goes back once the person chooses to leave", async () => {
    renderApp("/orders");
    fireEvent.click(screen.getByRole("link", { name: "New" }));
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(dialogTitle()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Leave and discard" }));
    await waitFor(() => expect(screen.getByText("Orders list page")).toBeTruthy());
    expect(window.location.pathname).toBe("/orders");
  });

  it("main.tsx listens for Back before it draws the router", () => {
    const src = readFileSync(join(__dirname, "../main.tsx"), "utf8");
    const listens = src.search(/^listenForBackFirst\(\);$/m);
    expect(listens).toBeGreaterThan(-1);
    expect(listens).toBeLessThan(src.indexOf("ReactDOM.createRoot("));
  });

  it("closing the tab or reloading asks while dirty, and not after allowNextUnload", () => {
    renderApp();
    const fire = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(fire()).toBe(false);
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    expect(fire()).toBe(true);
    allowNextUnload();
    expect(fire()).toBe(false);
  });

  it("unmounting the form drops the guard", () => {
    const { unmount } = renderApp();
    fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "Tan" } });
    expect(leaveGuardActive()).toBe(true);
    unmount();
    expect(leaveGuardActive()).toBe(false);
  });
});
