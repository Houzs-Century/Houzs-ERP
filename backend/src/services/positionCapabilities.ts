// ----------------------------------------------------------------------------
// positionCapabilities — the CATALOGUE and the GATE for per-position
// operational capabilities (the editable Roles & Permissions matrix).
//
// Owner ruling 2026-08-22: the Team module's Roles & Permissions screen must be
// EDITABLE in the UI. Page/menu access stays code-defined in positionPolicy
// (the 2026-07-18 architecture is untouched); this module carries the OTHER
// axis — "which operational verbs may this POSITION perform". Grants are rows
// in `position_capabilities` (PG mig 0322 / D1 mirror 150); the catalogue of
// valid keys lives HERE, in code, so a typo in the editor can never mint a
// phantom capability.
//
// Same fail-closed discipline as services/capabilities.ts:
//   * an absent/positionless caller resolves to DENIED, never granted;
//   * the `*` wildcard (role grant, or a god POSITION via the hydration
//     injection — Super Admin / Owner) passes every capability, which is why
//     the editor locks those rows;
//   * `hasPositionCapability` is THE gate. Enforcement sites (the DO
//     load/dispatch/revert split, invoice issuing) import it; the wire
//     capability map names it only once a site enforces it — a capability with
//     no enforcing gate is a UI hint, and the matrix screen says so.
// ----------------------------------------------------------------------------

export interface PositionCapabilityDef {
  key: string;
  label: string;
  group: string;
  description: string;
}

export const POSITION_CAPABILITY_DEFS: readonly PositionCapabilityDef[] = [
  {
    key: "scm.do.load",
    label: "Load",
    group: "Delivery",
    description:
      "Mark a delivery order LOADED at the warehouse (pre-ship — no stock movement, no customer email).",
  },
  {
    key: "scm.do.dispatch",
    label: "Dispatch",
    group: "Delivery",
    description:
      "Send a delivery order out. Stock is deducted at this step; the customer email follows the global mail switch (currently off).",
  },
  {
    key: "scm.do.revert",
    label: "Revert dispatch",
    group: "Delivery",
    description:
      "Exception power: pull a wrongly dispatched order back to LOADED — stock returns, fully audited.",
  },
  {
    key: "scm.do.problems",
    label: "Delivery problems",
    group: "Delivery",
    description:
      "Gets the notice when a driver presses Problem, and settles it: count as delivered, open a service case, or reschedule. Only works once the delivery to invoice flow is on.",
  },
  {
    key: "scm.do.courier_view",
    label: "Courier view",
    group: "Delivery",
    description:
      "See the courier parcels, and print or reprint their AWBs. Also needs SCM access; Sales staff stay refused even when ticked.",
  },
  {
    key: "scm.do.courier_manage",
    label: "Courier manage",
    group: "Delivery",
    description:
      "Everything in Courier view, plus pickup slots, fee estimate, create, cancel, mark picked up, AWB scan (Load alone also allows the scan) and reading the courier settings. Also needs SCM access; Sales staff stay refused even when ticked.",
  },
  {
    key: "scm.invoice.issue",
    label: "Issue invoices",
    group: "Finance",
    description: "Create sales invoices from delivery orders (DO → SI).",
  },
  {
    key: "scm.grn.post",
    label: "Post GRN",
    group: "Procurement",
    description:
      "Confirm a goods receipt so the stock goes in. Without it, Goods Receipt edit can only save drafts and set racks.",
  },
  {
    key: "scm.transfer.acknowledge",
    label: "Acknowledge transfers",
    group: "Warehouse",
    description:
      "Confirm that the goods of a posted stock transfer arrived at the receiving warehouse. Records who and when; stock does not move.",
  },
  {
    key: "scm.transfer.arrange_delivery",
    label: "Arrange transfer delivery",
    group: "Warehouse",
    description:
      "Be told when a posted stock transfer needs a lorry, until a Delivery Planning job is tied to it. Can also mark that no lorry is needed.",
  },
  {
    key: "pos.sales.teamTotal",
    label: "See team sales",
    group: "Sales",
    description:
      "POS My orders shows a Team card: the total sales of everyone in the same Team Directory team.",
  },
] as const;

const VALID_KEYS: ReadonlySet<string> = new Set(
  POSITION_CAPABILITY_DEFS.map((d) => d.key),
);

export function isValidPositionCapability(key: string): boolean {
  return VALID_KEYS.has(key);
}

/** The caller shape the gate reads — structurally satisfied by AuthUser.
 *  Absent fields deny, never grant. */
export interface PositionCapabilityCaller {
  permissions?: ReadonlyArray<string>;
  permissions_set?: ReadonlySet<string>;
  position_capabilities?: ReadonlyArray<string> | null;
}

/**
 * THE gate. `*` (role wildcard, or a god position via the hydration injection)
 * passes everything; otherwise the caller's position must hold a grant row.
 */
export function hasPositionCapability(
  user: PositionCapabilityCaller | null | undefined,
  key: string,
): boolean {
  if (!user) return false;
  if (!isValidPositionCapability(key)) return false;
  if (user.permissions_set?.has("*") || user.permissions?.includes("*")) return true;
  return (user.position_capabilities ?? []).includes(key);
}
