import { expect, test, vi } from "vitest";
import { hr_employees } from "../db/schema";
import { fakeBucket } from "../../tests/helpers/fakeBucket";
import { noteRefusedClockIn } from "../lib/system-upgrade-held";
import type { Env } from "../types";

const people = [
  { id: 1, empNo: "T-001", name: "Test Person", userId: 11, companyId: 1 },
  { id: 2, empNo: "T-002", name: "Other Company", userId: 12, companyId: 2 },
];
const pass = () => async (_c: unknown, next: () => Promise<void>) => { await next(); };
vi.mock("../middleware/auth", () => ({ requireAnyPermission: pass, requirePermission: pass, requireItPages: pass }));
vi.mock("../scm/lib/companyScope", () => ({ requireActiveCompanyId: () => ({ ok: true, companyId: 1 }) }));
vi.mock("../db/client", () => ({
  getDb: () => ({ select: () => ({ from: (table: unknown) => ({ where: async () => (table === hr_employees ? people : []) }) }) }),
}));

test("refused clock-ins: this company's people by name, unknown ones too, another company's not", async () => {
  const env = { POD_BUCKET: fakeBucket().bucket, SYSTEM_UPGRADE_CODE: "HC-TEST" } as unknown as Env;
  for (const who of ["user:11", "user:12", "an-old-sign-in"]) await noteRefusedClockIn(env, "HC-TEST", who);
  const { default: app } = await import("./systemUpgradeItems");
  const { rows } = await (await app.request("/clock-ins", {}, env)).json<{ rows: { employee: { name: string } | null }[] }>();
  expect(rows.map((r) => r.employee?.name ?? null).sort()).toEqual(["Test Person", null].sort());
});
