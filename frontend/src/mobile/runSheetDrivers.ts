import { driverKeyOf } from "../../../shared/src/lib/fleet-day/lorry-cards";

type FleetName = { id: string; name: string; full_name?: string | null };
type RunSheetDriver = { key: string; label: string };

const SEP = " / ";

/** The run-sheet driver filter: one choice per driver, however the crew was
 *  spelled (short name, full name, capitals). The choice shows the Fleet short
 *  name. A two-driver crew ("A / B") stays its own choice. PURE. */
export function runSheetDrivers(fleet: readonly FleetName[]) {
  const nameKey = driverKeyOf(fleet);
  const shortName = new Map(fleet.map((d) => [nameKey(d.name), d.name.trim()]));
  const keyOf = (crewDriver: string | null | undefined): string => (crewDriver ?? "").split(SEP).map(nameKey).filter(Boolean).join(SEP);
  const labelOf = (crewDriver: string): string => crewDriver.split(SEP).map((n) => shortName.get(nameKey(n)) ?? n.trim()).join(SEP);
  const choices = (crewDrivers: ReadonlyArray<string | null | undefined>): RunSheetDriver[] => {
    const byKey = new Map<string, RunSheetDriver>();
    for (const n of crewDrivers) {
      const key = keyOf(n);
      if (n && key && !byKey.has(key)) byKey.set(key, { key, label: labelOf(n) });
    }
    return [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
  };
  return { keyOf, choices };
}
