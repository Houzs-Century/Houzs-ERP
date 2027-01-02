import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerBox, customerPage } from "./CustomerBox";

const { post, putBinary } = vi.hoisted(() => ({ post: vi.fn(), putBinary: vi.fn() }));
vi.mock("../../portal/portalApi", () => ({ portalApi: { post, putBinary } }));

const LINK = "L".repeat(32);

beforeEach(() => {
  post.mockReset().mockResolvedValue({ ok: true });
  putBinary.mockReset().mockResolvedValue({ ok: true });
});

describe("writing to us while the system is closed", () => {
  it("only the pages opened with a customer's or supplier's link have the box", () => {
    expect(customerPage(`/survey/${LINK}`)).toEqual({ kind: "survey", token: LINK });
    expect(customerPage(`/portal/case/${LINK}`)).toEqual({ kind: "case", token: LINK });
    expect(customerPage(`/portal/case/MADE-UP/${LINK}`)).toEqual({ kind: "case", token: LINK });
    expect(customerPage(`/portal/supplier/${LINK}`)).toEqual({ kind: "supplier", token: LINK });
    for (const path of ["/", "/track", "/assr", "/survey/short", `/d/${LINK}`]) expect(customerPage(path)).toBeNull();
  });

  it("a rating and a comment are sent once", async () => {
    render(<CustomerBox page={{ kind: "survey", token: LINK }} open={false} onUnsent={() => {}} />);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "4" }));
    fireEvent.change(screen.getByLabelText("Comment (optional)"), { target: { value: " Made-up words " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/We have it/)).toBeTruthy();
    expect(post).toHaveBeenCalledWith(`/api/survey/${LINK}`, null, { rating: 4, notes: "Made-up words" });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("a message and a photo; what did not go stays to be sent again, what went is not sent twice", async () => {
    const photo = Object.assign(new File(["x"], "a.jpg", { type: "image/jpeg" }), { arrayBuffer: async () => new ArrayBuffer(1) });
    render(<CustomerBox page={{ kind: "case", token: LINK }} open={false} onUnsent={() => {}} />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Made-up words" } });
    fireEvent.change(screen.getByLabelText("Photos (optional)"), { target: { files: [photo] } });
    putBinary.mockRejectedValueOnce(new Error("No line"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No line");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("We have it"));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/portal/case/comments", LINK, { text: "Made-up words" });
    expect(putBinary).toHaveBeenCalledTimes(2);
    expect(putBinary.mock.calls[1][0]).toBe("/api/portal/case/attachments?ext=jpg&name=a.jpg");
  });

  it("a supplier's words go to the supplier's door", async () => {
    render(<CustomerBox page={{ kind: "supplier", token: LINK }} open={false} onUnsent={() => {}} />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Made-up words" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/supplier-portal/remarks", LINK, { note: "Made-up words" }));
  });
});
