import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPastRelease } from "./requestCorrelation";

const page = (status: number, body: string, type = "text/html; charset=utf-8") =>
  new Response(body, { status, headers: { "Content-Type": type } });
const noProgram = () => page(404, "<!DOCTYPE html><title>Deployment Not Found</title>");
const answers = (...list: Response[]) => vi.fn(async () => list.shift()!);

async function run(ask: () => Promise<Response>, mayRepeat?: boolean): Promise<Response> {
  const answer = fetchPastRelease(ask, mayRepeat);
  await vi.runAllTimersAsync();
  return answer;
}

describe("a request in the minute after a release", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("is asked again until our program answers", async () => {
    const ask = answers(noProgram(), noProgram(), page(200, "{}", "application/json"));
    expect((await run(ask)).status).toBe(200);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it("gives up after the third try, with the answer still readable", async () => {
    const ask = answers(noProgram(), noProgram(), noProgram());
    expect(await (await run(ask)).text()).toContain("Deployment Not Found");
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["our own not found", page(404, '{"error":"not_found"}', "application/json")],
    ["another web page with a 404", page(404, "<title>Nothing here</title>")],
    ["a server error, which may have saved", page(500, "")],
    ["a normal answer", page(200, "Deployment Not Found")],
  ])("%s is never asked again", async (_name, answer) => {
    const ask = answers(answer);
    expect(await run(ask)).toBe(answer);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(answer.bodyUsed).toBe(false);
  });

  it("a body that can be sent only once is sent once", async () => {
    const ask = answers(noProgram());
    expect((await run(ask, false)).status).toBe(404);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
