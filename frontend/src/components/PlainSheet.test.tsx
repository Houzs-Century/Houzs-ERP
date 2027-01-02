import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useTabTrap } from "../lib/tabTrap";
import { PlainSheet } from "./PlainSheet";

const tab = (shiftKey: boolean) => fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey });

function WindowBehind() {
  const panel = useRef<HTMLDivElement>(null);
  useTabTrap(panel, true);
  return <div ref={panel}><button>Behind</button></div>;
}

describe("PlainSheet", () => {
  beforeAll(() => {
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(document.body);
  });
  afterAll(() => vi.restoreAllMocks());
  afterEach(() => cleanup());

  it("keeps Tab inside, from the chosen round button too, when another window is open behind it", () => {
    render(
      <>
        <WindowBehind />
        <PlainSheet label="Report" onClose={() => {}} onBackdrop={null}>
          <input type="radio" name="why" aria-label="One" />
          <input type="radio" name="why" aria-label="Two" defaultChecked />
          <button>Cancel</button>
        </PlainSheet>
      </>,
    );
    screen.getByLabelText("Two").focus();
    tab(true);
    expect(document.activeElement).toBe(screen.getByText("Cancel"));
    tab(false);
    expect(document.activeElement).toBe(screen.getByLabelText("Two"));
  });

  it("gives Tab back to the window behind once it closes", () => {
    const { rerender } = render(<><WindowBehind /><PlainSheet label="Report" onClose={() => {}} onBackdrop={null}><button>Cancel</button></PlainSheet></>);
    rerender(<><WindowBehind /></>);
    tab(false);
    expect(document.activeElement).toBe(screen.getByText("Behind"));
  });
});
