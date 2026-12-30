import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { AUTH_TOKEN_KEY } from "../../../lib/authToken";
import { authedFetch } from "./authed-fetch";

const draft = (n: number, over: object = {}) => ({
  doId: `do-${n}`, doNumber: `HC-DO-${n}`, createdAt: "2026-12-29T02:00:00Z", waiting: false,
  goods: [{ name: "Bamboo Pillow", qty: 2 }], goodsLeft: false, otherSos: [] as string[], ...over,
});
const bodies: Array<Record<string, unknown>> = [];
let question: Record<string, unknown>;

beforeEach(() => {
  bodies.length = 0;
  question = { companyId: 1, otherGoods: true, canGoOn: true, postageDo: draft(1) };
  localStorage.setItem(AUTH_TOKEN_KEY, "test-token");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    const answered = Object.keys((body.postageDraft ?? {}) as object).length;
    return answered > (question.then ? 1 : 0)
      ? new Response(JSON.stringify({ id: "new", doNumber: "HC-DO-9" }), { status: 201 })
      : new Response(JSON.stringify({ error: "on_postage_draft", message: "x", ...question, ...(answered ? { postageDo: question.then } : {}) }), { status: 409 });
  }));
});

const convert = (soItemId = "a") => authedFetch("/delivery-orders-mfg/from-sos", { method: "POST", body: JSON.stringify({ picks: [{ soItemId, qty: 2 }] }) });
const click = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); };
const button = (name: string) => screen.findByRole("button", { name });

test("nothing is picked at first; the pick goes with the second try", async () => {
  question.postageDo = draft(1, { goodsLeft: true, otherSos: ["HC-SO-44"] });
  const done = convert();
  expect((await button("Continue") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("2 x Bamboo Pillow")).toBeTruthy();
  expect(screen.getByText("HC-DO-1 also carries other goods of HC-SO-44. They need a new postage DO.")).toBeTruthy();
  await click(screen.getByLabelText(/Cancel the postage DO and send by lorry/));
  await click(await button("Continue"));
  await done;
  expect(bodies[1]).toMatchObject({ picks: [{ soItemId: "a", qty: 2 }], postageDraft: { "do-1": "cancel" } });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("goods that come from no SO are named without one", async () => {
  question.postageDo = draft(1, { goodsLeft: true });
  const done = convert().catch(() => null);
  expect(await screen.findByText("HC-DO-1 also carries other goods. They need a new postage DO.")).toBeTruthy();
  await click(await button("Back"));
  await done;
});

test("Back creates nothing", async () => {
  const done = convert().catch((e: unknown) => e as Error);
  await click(await button("Back"));
  expect((await done as Error).message).toContain("No delivery order was created");
  expect(bodies).toHaveLength(1);
});

test("a DO that SPX is booking cannot be cancelled; the other goods can go", async () => {
  question.postageDo = draft(1, { waiting: true });
  const done = convert();
  await screen.findByText("These goods are being booked with SPX");
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.getByRole("link", { name: "Open HC-DO-1" }).getAttribute("href")).toBe("/scm/delivery-orders/do-1?company=1");
  await click(await button("Convert the other goods"));
  await done;
  expect(bodies[1]!.postageDraft).toEqual({ "do-1": "keep" });
});

test("with no other goods nothing is said about them", async () => {
  Object.assign(question, { otherGoods: false, canGoOn: false, postageDo: draft(1, { waiting: true }) });
  const done = convert().catch(() => null);
  await screen.findByText("These goods are being booked with SPX");
  expect(screen.queryByText(/other goods/i)).toBeNull();
  await click(await button("Back"));
  await done;
});

test("the server's question about a second postage DO comes after the first answer, and both answers are sent", async () => {
  question.then = draft(2);
  const done = convert();
  await click(await screen.findByLabelText(/Cancel the postage DO and send by lorry/));
  await click(await button("Continue"));
  expect(await screen.findByText("HC-DO-2")).toBeTruthy();
  await click(screen.getByLabelText(/Keep the postage DO/));
  await click(await button("Continue"));
  await done;
  expect(bodies.map((b) => b.postageDraft)).toEqual([undefined, { "do-1": "cancel" }, { "do-1": "cancel", "do-2": "keep" }]);
});

test("two SOs converted at once are asked one after the other", async () => {
  const both = Promise.all([convert("a"), convert("b")]);
  for (let n = 0; n < 2; n++) {
    await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
    await click(await screen.findByLabelText(/Keep the postage DO/));
    await click(await button("Continue"));
  }
  await both;
  expect(bodies.filter((b) => b.postageDraft)).toHaveLength(2);
});
