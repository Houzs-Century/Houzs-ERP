import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ on: true, permissions: ["*"], ticks: [] as string[] }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ user: { permissions: state.permissions, position_capabilities: state.ticks, capabilities: { "scm.postage.on": state.on } }, can: () => true, pageAccess: () => "full" }),
}));

import { ScmHub } from "./ScmHub";
import { ScmSubgroupHub } from "./ScmSubgroupHub";

afterEach(() => {
  cleanup();
  Object.assign(state, { on: true, permissions: ["*"], ticks: [] });
});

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

  it.each([[[], false], [["scm.do.load"], true], [["scm.do.courier_manage"], true]])("Courier Packing with the ticks %j: %s", (ticks, shown) => {
    Object.assign(state, { permissions: ["scm.access"], ticks });
    render(<MemoryRouter><ScmHub /></MemoryRouter>);
    expect(screen.queryAllByText("Courier Packing").length > 0).toBe(shown);
    cleanup();
    render(<MemoryRouter><ScmSubgroupHub groupId="scm-warehouse" description="" /></MemoryRouter>);
    expect(screen.queryAllByText("Courier Packing").length > 0).toBe(shown);
  });
});
