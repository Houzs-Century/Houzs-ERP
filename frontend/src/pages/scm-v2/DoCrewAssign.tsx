import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../../components/Button";
import { SearchableSelect } from "../../vendor/scm/components/SearchableSelect";
import { useAssignDoCrew } from "../../vendor/scm/lib/delivery-planning-queries";
import { useDrivers } from "../../vendor/scm/lib/drivers-queries";
import { useHelpers } from "../../vendor/scm/lib/helpers-queries";
import { useLorries } from "../../vendor/scm/lib/lorries-queries";
import { writeFailedAs } from "../../vendor/scm/lib/mutation-error";

export type DoCrewSnapshot = {
  driver_1_id?: string | null;
  helper_1_id?: string | null;
  helper_2_id?: string | null;
  lorry_id?: string | null;
};

export type CrewPick = { driver1Id: string; helper1Id: string; helper2Id: string; lorryId: string };

/** The seats the DO crew endpoint takes; an empty pick clears that seat. */
export function crewBody(p: CrewPick): { driver1Id: string | null; helper1Id: string | null; helper2Id: string | null; lorryId: string | null } {
  return {
    driver1Id: p.driver1Id || null,
    helper1Id: p.helper1Id || null,
    helper2Id: p.helper2Id || null,
    lorryId: p.lorryId || null,
  };
}

/** Assign the driver, helpers and lorry of one delivery order, draft or confirmed (owner 2026-12-08). */
export function DoCrewAssign({ doId, driverId, crew, onClose }: {
  doId: string;
  driverId: string | null;
  crew: DoCrewSnapshot | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const assign = useAssignDoCrew();
  const drivers = useDrivers().data ?? [];
  const helpers = useHelpers().data ?? [];
  const lorries = useLorries().data ?? [];
  const [pick, setPick] = useState<CrewPick>({
    driver1Id: crew?.driver_1_id ?? driverId ?? "",
    helper1Id: crew?.helper_1_id ?? "",
    helper2Id: crew?.helper_2_id ?? "",
    lorryId: crew?.lorry_id ?? "",
  });
  const set = (k: keyof CrewPick) => (v: string) => setPick((p) => ({ ...p, [k]: v }));
  const driverOpts = drivers.filter((d) => d.active !== false).map((d) => ({ value: d.id, label: d.name }));
  const helperOpts = helpers.map((h) => ({ value: h.id, label: h.name }));
  const lorryOpts = lorries.map((l) => ({ value: l.id, label: l.plate }));

  const save = () => {
    assign.mutate({ doId, ...crewBody(pick) }, {
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ["mfg-delivery-order-detail", doId] });
        onClose();
      },
      onError: writeFailedAs("Crew not saved"),
    });
  };

  const field = (label: string, value: string, onChange: (v: string) => void, options: Array<{ value: string; label: string }>) => (
    <label className="flex flex-col gap-1 text-[11px] font-semibold uppercase tracking-brand text-ink-secondary">
      {label}
      <SearchableSelect value={value} onChange={onChange} options={[{ value: "", label: "None" }, ...options]} ariaLabel={label} placeholder="Type to search" chevron />
    </label>
  );

  return (
    <div className="mt-3 flex flex-col gap-3" role="group" aria-label="Assign crew">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        {field("Lorry", pick.lorryId, set("lorryId"), lorryOpts)}
        {field("Driver", pick.driver1Id, set("driver1Id"), driverOpts)}
        {field("Helper 1", pick.helper1Id, set("helper1Id"), helperOpts)}
        {field("Helper 2", pick.helper2Id, set("helper2Id"), helperOpts)}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose} disabled={assign.isPending}>Cancel</Button>
        <Button type="button" variant="primary" onClick={save} disabled={assign.isPending}>{assign.isPending ? "Saving…" : "Save crew"}</Button>
      </div>
    </div>
  );
}
