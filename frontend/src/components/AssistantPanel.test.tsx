import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter } from "react-router-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./AssistantPanelContext", () => ({
  useAssistantPanel: () => ({ open: true, closePanel: vi.fn() }),
}));
vi.mock("./AssistantChat", () => ({
  default: ({ className }: { className?: string }) => (
    <div data-testid="chat" className={className}>
      chat
    </div>
  ),
}));

const panelSource = () =>
  readFileSync(join(process.cwd(), "src", "components", "AssistantPanelBody.tsx"), "utf8");

describe("AssistantPanel", () => {
  afterEach(cleanup);

  it("keeps the chat out of the startup bundle by importing it lazily", () => {
    const src = panelSource();
    expect(src).not.toMatch(/^import[^;]*from "\.\/AssistantChat";/m);
    expect(src).toContain('lazy(() => import("./AssistantChat"))');
  });

  it("keeps the panel itself out of the startup bundle too", () => {
    const src = readFileSync(join(process.cwd(), "src", "components", "AssistantPanel.tsx"), "utf8");
    expect(src).toContain('lazy(() => import("./AssistantPanelBody"))');
  });

  it("shows the chat once the open panel has loaded it", async () => {
    const { AssistantPanel } = await import("./AssistantPanel");
    render(
      <MemoryRouter>
        <AssistantPanel />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("button", { name: "Close assistant" })).toBeTruthy();
    expect((await screen.findByTestId("chat")).className).toBe("flex-1");
  });
});
