import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ on: true }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { permissions: ["*"], capabilities: { "scm.postage.on": state.on } }, can: () => true, pageAccess: () => "full" }),
}));

import { ScmHub } from "./ScmHub";
import { ScmSubgroupHub } from "./ScmSubgroupHub";

afterEach(cleanup);

const PAGES = ["Courier Shipment", "Courier Packing"];

describe("the section pages follow the switch of postage by SPX", () => {
  it.each([true, false])("on: %s", (on) => {
    state.on = on;
    render(<MemoryRouter><ScmHub /></MemoryRouter>);
    expect(PAGES.map((name) => screen.queryAllByText(name).length > 0)).toEqual([on, on]);
    cleanup();
    render(<MemoryRouter><ScmSubgroupHub groupId="scm-transportation" description="" /><ScmSubgroupHub groupId="scm-warehouse" description="" /></MemoryRouter>);
    expect(PAGES.map((name) => screen.queryAllByText(name).length > 0)).toEqual([on, on]);
    expect(screen.queryAllByText("Delivery Planning").length).toBeGreaterThan(0);
  });
});
