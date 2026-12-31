import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdUnsavedWork } from "../lib/unsavedWork";
import { PullToRefresh } from "./PullToRefresh";

const confirm = vi.fn(async () => false);
vi.mock("../hooks/useDialog", () => ({ useDialogOptional: () => ({ confirm }) }));
vi.mock("../hooks/useToast", () => ({ useToast: () => ({ error: vi.fn() }) }));

describe("pull to refresh", () => {
  let release = () => {};
  afterEach(() => release());

  it("asks before reloading over unsaved work", async () => {
    release = holdUnsavedWork();
    const { container } = render(<PullToRefresh><p>list</p></PullToRefresh>);
    const wrap = container.firstElementChild!;
    fireEvent.touchStart(wrap, { touches: [{ clientY: 0 }] });
    fireEvent.touchMove(wrap, { touches: [{ clientY: 300 }] });
    await act(async () => { fireEvent.touchEnd(wrap); });
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  });
});
