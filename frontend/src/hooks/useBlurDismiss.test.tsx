import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BLUR_DISMISS_MS, useBlurDismiss } from "./useBlurDismiss";

let dismissed = 0;

function Probe() {
  const afterBlur = useBlurDismiss();
  return (
    <input
      aria-label="field"
      onBlur={() => afterBlur(() => { dismissed += 1; })}
    />
  );
}

beforeEach(() => {
  dismissed = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a picker that closes after blur", () => {
  test("closes while the field is still on screen", () => {
    render(<Probe />);
    fireEvent.blur(screen.getByLabelText("field"));
    act(() => { vi.advanceTimersByTime(BLUR_DISMISS_MS); });
    expect(dismissed).toBe(1);
  });

  test("does NOT close after the field is gone — the timer is cleared on unmount", () => {
    const view = render(<Probe />);
    fireEvent.blur(screen.getByLabelText("field"));
    view.unmount();
    act(() => { vi.advanceTimersByTime(BLUR_DISMISS_MS * 4); });
    expect(dismissed).toBe(0);
  });

  test("a second blur replaces the first instead of closing twice", () => {
    render(<Probe />);
    const field = screen.getByLabelText("field");
    fireEvent.blur(field);
    act(() => { vi.advanceTimersByTime(BLUR_DISMISS_MS - 20); });
    fireEvent.blur(field);
    act(() => { vi.advanceTimersByTime(BLUR_DISMISS_MS * 2); });
    expect(dismissed).toBe(1);
  });
});
