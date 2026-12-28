import { describe, expect, test } from "vitest";
import { makeSupplierDocLoaders, type ScmJsonGetter } from "../../../../../shared/src/vendor/scm/lib/supplier-doc-data-core";

const refusedFullRead: ScmJsonGetter = async <T,>(path: string) => {
  if (path !== "/fabric-tracking/lite") throw new Error("Forbidden: needs view access to scm.procurement.products");
  return { fabrics: [{ fabric_code: "XX-001", supplier_code: "SUP-9", fabric_description: "Sample weave" }] } as T;
};

describe("supplier document fabric codes", () => {
  test("come from the light read, which needs no Products right", async () => {
    const loaders = makeSupplierDocLoaders(refusedFullRead);
    const { ext, desc } = await loaders.loadCustomerFabricMaps([{ variants: { fabricCode: "XX-001" } }]);
    expect(ext.get("XX-001")).toBe("SUP-9");
    expect(desc.get("XX-001")).toBe("Sample weave");
  });
});
