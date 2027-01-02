import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_RULES, REPORT_SENT, ReportAnswer, ReportChatActions, useChatRules } from "./staffReport";

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../api/client", () => ({ api: { get, post } }));

beforeEach(() => {
  get.mockReset();
  post.mockReset().mockResolvedValue({ ok: true });
});

describe("reporting a message", () => {
  it("asks for a reason, sends it and thanks the reporter", async () => {
    render(<ReportChatActions activityId={41} hasSender />);
    fireEvent.click(screen.getByRole("button", { name: "Report message" }));
    const send = screen.getByRole("button", { name: "Send report" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Sexual"));
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(REPORT_SENT));
    expect(post).toHaveBeenCalledWith("/api/content-reports/project-chat", { activityId: 41, target: "message", reason: "sexual", note: "" });
  });

  it("reports the person, and keeps the form with the server's words when it is refused", async () => {
    post.mockRejectedValueOnce(new Error("You have sent many reports. Please try again later."));
    render(<ReportChatActions activityId={41} hasSender />);
    fireEvent.click(screen.getByRole("button", { name: "Report this person" }));
    fireEvent.click(screen.getByLabelText("Something else"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("many reports"));
    expect(post.mock.calls[0]![1]).toMatchObject({ target: "person" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the stored answer when an AI answer is reported", async () => {
    render(<ReportAnswer messageId="m-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Report this answer" }));
    fireEvent.click(screen.getByLabelText("Rude or threatening"));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(post).toHaveBeenCalledWith("/api/content-reports/assistant", { messageId: "m-1", reason: "rude", note: "" });
  });
});

function Composer({ userId, onSend }: { userId: number; onSend: () => void }) {
  const rules = useChatRules(userId);
  return (
    <>
      <button type="button" onClick={() => rules.whenAgreed(onSend)}>post</button>
      {rules.notice}
    </>
  );
}

const rulesShown = () => screen.getAllByRole("listitem").map((li) => li.textContent).join(" ");

describe("the chat rules before the first post", () => {
  it("holds the post until I agree, and does not ask again", async () => {
    get.mockResolvedValue({ agreed: false });
    const onSend = vi.fn();
    render(<Composer userId={1} onSend={onSend} />);
    fireEvent.click(screen.getByText("post"));
    await waitFor(() => expect(rulesShown()).toBe(CHAT_RULES));
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "I agree" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledWith("/api/content-reports/rules/agree", {});

    fireEvent.click(screen.getByText("post"));
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("does not post when the notice is closed", async () => {
    get.mockResolvedValue({ agreed: false });
    const onSend = vi.fn();
    render(<Composer userId={2} onSend={onSend} />);
    fireEvent.click(screen.getByText("post"));
    await waitFor(() => expect(rulesShown()).toBe(CHAT_RULES));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("goes straight through for somebody who agreed on another device", async () => {
    get.mockResolvedValue({ agreed: true });
    const onSend = vi.fn();
    render(<Composer userId={3} onSend={onSend} />);
    fireEvent.click(screen.getByText("post"));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
