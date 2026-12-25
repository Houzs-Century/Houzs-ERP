import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { UnloadedNotice } from "./UnloadedNotice";
import { BADGE_COUNTS_KEY } from "../hooks/useAmendmentApprovals";

afterEach(cleanup);

const LINE = /Some information could not be loaded/;

function Page({ queryKey, read, says }: { queryKey: readonly string[]; read: () => Promise<string>; says?: string }) {
  const q = useQuery({ queryKey, queryFn: read, retry: false });
  return <div data-testid={q.isError ? "failed" : "waiting"}>{q.data ?? (q.isError ? says : "")}</div>;
}

const open = (page: React.ReactNode) => {
  const client = new QueryClient();
  const view = (inner: React.ReactNode) => (
    <QueryClientProvider client={client}>
      <div>
        <UnloadedNotice placement="page" />
        {inner}
      </div>
    </QueryClientProvider>
  );
  const r = render(view(page));
  return { leave: () => r.rerender(view(null)) };
};

const refuse = (status?: number) => () => Promise.reject(Object.assign(new Error("no"), { status }));

describe("UnloadedNotice", () => {
  it("shows for a failed read of the open page, goes after a good answer", async () => {
    let good = false;
    open(<Page queryKey={["orders"]} read={() => (good ? Promise.resolve("12 orders") : refuse(500)())} />);
    await screen.findByText(LINE);
    good = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("12 orders");
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("goes when the page is left", async () => {
    const { leave } = open(<Page queryKey={["orders"]} read={refuse()} />);
    await screen.findByText(LINE);
    leave();
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
  });

  it.each([
    ["a background count", [...BADGE_COUNTS_KEY], 500, undefined],
    ["a refusal for access", ["orders"], 403, undefined],
    ["a page that already says so", ["orders"], 500, "Orders did not load."],
  ])("stays quiet for %s", async (_name, key, status, says) => {
    open(<Page queryKey={key} read={refuse(status)} says={says} />);
    await screen.findByTestId("failed");
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
  });
});
