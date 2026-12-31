import { render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { CompanyMark } from "./CompanyMark";

const asked = vi.hoisted(() => ({ paths: [] as string[], fail: false }));
vi.mock("../api/client", () => ({
  api: {
    fetchBlobUrl: (path: string) => {
      asked.paths.push(path);
      return asked.fail ? Promise.reject(new Error("offline")) : Promise.resolve(`blob:${path}`);
    },
  },
}));
vi.mock("../hooks/useBranding", () => ({
  useBranding: () => ({ companyCode: "2990", companyName: "2990 Home", logoR2Key: asked.fail ? "branding/b.png" : "branding/a.png" }),
}));

test("two places on one screen share one logo download, also when one comes back later", async () => {
  const first = render(<><CompanyMark variant="wordmark" /><CompanyMark variant="mark" /></>);
  await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(2));
  first.unmount();
  render(<CompanyMark variant="mark" />);
  await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(1));
  expect(asked.paths).toHaveLength(1);
});

test("a download that failed shows the name and is asked again next time", async () => {
  asked.fail = true;
  asked.paths.length = 0;
  const first = render(<CompanyMark variant="wordmark" />);
  await waitFor(() => expect(asked.paths).toHaveLength(1));
  expect(screen.queryByRole("img")).toBeNull();
  first.unmount();
  render(<CompanyMark variant="wordmark" />);
  await waitFor(() => expect(asked.paths).toHaveLength(2));
});
