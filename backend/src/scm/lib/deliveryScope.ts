// ─────────────────────────────────────────────────────────────────────────
// deliveryScope.ts — per-assignee row visibility for the Delivery / TMS module.
//
// THE GAP THIS CLOSES (owner rule, Lim Wei Siang): a Driver / Helper may see
// ONLY the delivery jobs assigned to THEIR OWN name (plus their own history),
// and may act (POD / step submit) ONLY on a job they are assigned to. PR #747
// gave Driver/Helper page-level VIEW of the Delivery Planning board
// (scm.transportation.drivers = view) but NO row scope — so a Driver currently
// sees EVERY job on the board, not just their own. This module is the row scope.
//
// TWO SIGNALS, BOTH MUST AGREE BEFORE WE NARROW A CALLER — the conservative,
// no-lockout, no-ops-regression design the go-live charter demands:
//
//   1. INTENT — resolvePositionPolicy (services/positionPolicy.ts, THE one
//      position policy) must classify the caller into the `restricted` cohort
//      (Driver / Helper / Storekeeper / Storekeeper Supervisor — the positions
//      whose page access is confined to the transportation view). We key on the
//      policy's cohort, NOT a raw position_name regex, so a position rename can
//      never silently inject or drop a restriction (the rename hazard the policy
//      itself documents). Anyone the policy leaves at `full`/`sales` — every
//      dispatcher / ops / office / management / sales caller — is UNSCOPED and
//      keeps the whole board, exactly as today.
//
//   2. IDENTITY — the caller must resolve to at least one scm.drivers or
//      scm.helpers row via the `user_id` link (the internal-staff → fleet-row
//      sync: a Driver position upserts scm.drivers.user_id, a Helper/Storekeeper
//      position upserts scm.helpers.user_id). Those linked ids ARE the scope: a
//      job is theirs when its assigned driver/helper id is in this set.
//
// WHY BOTH, AND WHY FAIL OPEN WHEN THEY DISAGREE. The overriding safety rule is
// "must NOT lock a Driver out of their OWN jobs, and must NOT reduce anything
// for full/ops/dispatcher". So:
//   · policy says full but a stray fleet row exists (an ops person once entered
//     as a driver) → NOT scoped → sees all. Ops is never narrowed by accident.
//   · policy says restricted but no fleet link resolves → the answer SPLITS by
//     whether the caller is FLEET personnel:
//       - Driver / Helper (isFleetPosition) FAIL CLOSED to an EMPTY self scope —
//         an unlinked driver sees an empty board, never the whole fleet's jobs
//         (owner: 只能看到分配给自己的). Fixing the link is an admin action, not
//         a reason to expose everyone.
//       - Storekeeper / Storekeeper Supervisor (restricted but NOT fleet) keep
//         the whole board — it is a coordination surface for them, not a run
//         sheet, so nothing narrows for them.
//     A LOOKUP ERROR (transient, or the link column absent in a bare test DB)
//     still fails OPEN for everyone — a DB fault is not a "you are unlinked"
//     fact and must never lock a driver out mid-shift.
// The result: a linked Driver/Helper sees their own jobs; an UNLINKED one sees
// nothing; every non-fleet caller and every transient failure resolves to the
// whole-board view. In production the sync guarantees the link.
//
// UNASSIGNED JOBS. A board row / trip with no driver+helper assigned is NOT any
// one driver's job. A scoped caller does not see it (empty assignment never
// matches a self scope); ops/dispatcher, being unscoped, still do. That matches
// the owner ruling "a random driver no; ops/dispatcher yes".
// ─────────────────────────────────────────────────────────────────────────

import { resolvePositionPolicy, isFleetPosition } from "../../services/positionPolicy";
import type { PositionPolicyRow } from "../../services/positionPolicyRows";
import { normalizePlate } from "./plate-normalize";

/** The caller shape this module reads — a subset of the SCM `houzsUser`
 *  (env.ts Variables.houzsUser): the real Houzs integer user id plus the org +
 *  permission fields positionPolicy / the wildcard check need. Tolerant so the
 *  bridge's houzsUser satisfies it without a cast. */
export interface DeliveryScopeCaller {
  id?: number | null;
  position_name?: string | null;
  department_name?: string | null;
  position_policy?: PositionPolicyRow | null;
  permissions?: ReadonlyArray<string> | ReadonlySet<string>;
  permissions_set?: ReadonlySet<string>;
}

// LORRY-PLATE ARM (owner, 2026-11-28). ONE PHONE PER LORRY: a "lorry account"
// (an Outsource Transporter login named after a PLATE, e.g. "MCF 3084", linked
// to its own scm.drivers row) must see + POD every delivery on its PLATE, no
// matter WHICH person is the assigned Driver. The owner dispatches Lorry Plate =
// the lorry and Driver = whoever drives it that day, so the lorry account is
// never the assigned driver id — the driver-id arm alone showed it nothing. So a
// `self` scope also carries the login's OWN lorry plate(s), and a job matches
// when ITS lorry plate equals one of them. Plates are compared in the repo's ONE
// canonical form (plate-normalize.ts: letters+digits only, uppercased) because
// production stores them inconsistently — the login name is "MCF 3084" (spaced),
// scm.lorries.plate is "MCF3084", and delivery_order_crew.lorry_plate holds BOTH
// — so only canonicalisation makes them meet. An empty plate never matches, so
// this never links two plate-less accounts.

/** The resolved visibility. `all` = no restriction (the whole board, unchanged).
 *  `self` = only jobs whose assigned driver id ∈ driverIds OR helper id ∈
 *  helperIds, OR whose lorry plate (canonicalised) ∈ lorryPlates. */
export type DeliveryScope =
  | { readonly mode: "all" }
  | {
      readonly mode: "self";
      readonly driverIds: ReadonlySet<string>;
      readonly helperIds: ReadonlySet<string>;
      /** Canonical plates (normalizePlate) of the login's OWN lorry account(s);
       *  empty for a person driver / unlinked login, so it widens nobody by
       *  accident (owner 2026-11-28). */
      readonly lorryPlates: ReadonlySet<string>;
    };

const SCOPE_ALL: DeliveryScope = { mode: "all" };

/** A job's assigned crew, as raw ids (nulls tolerated — an empty/absent id never
 *  matches). SO/board rows source these from the DO header + delivery_order_crew;
 *  trips from trips.driver_id / helper_1_id / helper_2_id. */
export interface CrewAssignment {
  readonly driverIds: ReadonlyArray<string | null | undefined>;
  readonly helperIds: ReadonlyArray<string | null | undefined>;
  /** The delivery's own lorry plate (any spelling — it is canonicalised before
   *  the match). Null/empty never matches. Board SO rows carry the
   *  delivery_order_crew.lorry_plate; trip-based rows resolve trips.lorry_id →
   *  scm.lorries.plate. See docs/modules/delivery-tms.md (owner 2026-11-28). */
  readonly lorryPlate?: string | null;
}

function hasWildcard(caller: DeliveryScopeCaller): boolean {
  if (caller.permissions_set?.has("*")) return true;
  const p = caller.permissions;
  if (!p) return false;
  return Array.isArray(p) ? p.includes("*") : (p as ReadonlySet<string>).has("*");
}

/** The trips and jobs that belong to this person themselves. */
export type OwnFleetScope = Extract<DeliveryScope, { mode: "self" }>;

/**
 * The person's OWN driver / helper rows and lorry plates, whatever their
 * position: an office user has none, so nothing matches. `null` when the lookup
 * failed, which is not the same as "not a driver".
 */
export async function ownFleetScope(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every scm caller
  sb: any,
  userId: number,
): Promise<OwnFleetScope | null> {
  const driverIds = new Set<string>();
  const helperIds = new Set<string>();
  // The login's OWN lorry plate(s), for the lorry-plate arm above. We read the
  // login's own driver row only — NEVER expand by other drivers' `vehicle` (the
  // abandoned approach that would show one driver another's lorry; owner 2026-11-28):
  // the plate is the login's account identity. `vehicle` if an admin set it
  // (Fleet profile), else the account `name` — for a lorry account the name IS
  // the plate ("MCF 3084"). normalizePlate drops anything with no alphanumerics,
  // so a person driver whose name is not a plate contributes nothing matchable.
  const lorryPlates = new Set<string>();
  try {
    const [d, h] = await Promise.all([
      sb.from("drivers").select("id, vehicle, name, full_name").eq("user_id", userId),
      sb.from("helpers").select("id").eq("user_id", userId),
    ]);
    if (d?.error || h?.error) return null;
    for (const r of (d?.data ?? []) as Array<{ id?: string; vehicle?: string | null; name?: string | null; full_name?: string | null }>) {
      if (r.id) driverIds.add(String(r.id));
      for (const raw of r.vehicle ? [r.vehicle] : [r.name, r.full_name]) {
        const plate = normalizePlate(raw);
        if (plate) lorryPlates.add(plate);
      }
    }
    for (const r of (h?.data ?? []) as Array<{ id?: string }>) if (r.id) helperIds.add(String(r.id));
  } catch (e) {
    console.log(
      `[deliveryScope] fleet link lookup failed for user=${userId}: ${String((e as Error)?.message ?? e).slice(0, 160)}`,
    );
    return null;
  }

  return { mode: "self", driverIds, helperIds, lorryPlates };
}

/**
 * Resolve a caller's delivery-board row scope. `all` for every unscoped caller
 * (wildcard, or any position the policy does not confine to the transportation
 * view, or a restricted caller with no resolvable fleet identity — see the
 * fail-open rationale in the file header); `self` with the caller's linked
 * driver + helper ids otherwise.
 *
 * `sb` is the scm-scoped PostgREST client (c.get('supabase')); the driver/helper
 * lookups run against scm.drivers / scm.helpers by their user_id link. A lookup
 * error is swallowed to `all` (fail open — never a lockout, never a 500 on a DB
 * that predates the link column).
 */
export async function resolveDeliveryScope(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  caller: DeliveryScopeCaller | null | undefined,
): Promise<DeliveryScope> {
  if (!caller) return SCOPE_ALL;
  if (hasWildcard(caller)) return SCOPE_ALL;

  const policy = resolvePositionPolicy(
    {
      position_name: caller.position_name ?? null,
      department_name: caller.department_name ?? null,
    },
    caller.position_policy ?? null,
  );
  if (policy.cohort !== "restricted") return SCOPE_ALL;

  const uid = caller.id;
  if (uid == null || !Number.isFinite(Number(uid))) return SCOPE_ALL;

  const own = await ownFleetScope(sb, Number(uid));
  if (!own) return SCOPE_ALL;

  // A restricted caller with NO fleet identity: FLEET personnel (Driver/Helper)
  // fail CLOSED to an empty self scope — an empty self matches no assignment, so
  // an unlinked driver sees nothing rather than the whole fleet (owner: 只能看
  // 到分配给自己的). A restricted NON-fleet caller (Storekeeper / Supervisor)
  // keeps the whole board. A transient lookup error already returned SCOPE_ALL
  // above, so this branch is only the clean "no rows" case.
  if (own.driverIds.size === 0 && own.helperIds.size === 0) {
    // No driver/helper row ⇒ no lorry plate either (lorryPlates is only built
    // from the login's own driver rows), so a fail-closed fleet login matches
    // nothing on ANY arm — including the new plate arm. Still closed (owner 2026-11-28).
    return isFleetPosition(caller.position_name ?? null, caller.position_policy ?? null)
      ? own
      : SCOPE_ALL;
  }

  return own;
}

/**
 * Is a job (with the given crew) visible to / actionable by this scope? `all`
 * matches everything; `self` matches iff the job carries at least one of the
 * caller's driver or helper ids. An empty assignment (unassigned job) never
 * matches a `self` scope.
 */
export function scopeMatchesAssignment(
  scope: DeliveryScope,
  assignment: CrewAssignment,
): boolean {
  if (scope.mode === "all") return true;
  for (const d of assignment.driverIds) if (d && scope.driverIds.has(String(d))) return true;
  for (const h of assignment.helperIds) if (h && scope.helperIds.has(String(h))) return true;
  // Lorry-plate arm (owner 2026-11-28): the job's own lorry plate equals one of
  // the login's plates (both canonicalised). Guarded on size + a non-empty
  // canonical plate so an empty/absent plate — the common case for typed crew
  // with no lorry — never matches, and a login with no plate (a person) never gains a row.
  if (scope.lorryPlates.size > 0 && assignment.lorryPlate) {
    const plate = normalizePlate(assignment.lorryPlate);
    if (plate && scope.lorryPlates.has(plate)) return true;
  }
  return false;
}

/**
 * True if ANY of the given plates (any spelling) is one of the login's OWN lorry
 * plates — the lorry-plate arm as a standalone check, for paths that have a list
 * of a job's plates rather than a CrewAssignment (a project leg's lorry FK plus
 * the plates in its setup/dismantle crew JSON). Only a `self` scope that carries
 * plates (a lorry account) ever matches; empty/null plates and a person-driver or
 * unlinked scope (no plates) match nothing — so it only ADDS authorization for a
 * lorry account and never widens anyone else (owner 2026-11-28).
 */
export function anyLorryPlateInScope(
  scope: DeliveryScope,
  plates: ReadonlyArray<string | null | undefined>,
): boolean {
  if (scope.mode !== "self" || scope.lorryPlates.size === 0) return false;
  for (const raw of plates) {
    const p = normalizePlate(raw ?? "");
    if (p && scope.lorryPlates.has(p)) return true;
  }
  return false;
}

/**
 * Which company a Delivery-Order status WRITE should scope to.
 *
 * THE GAP THIS CLOSES (owner, 2026-11-03): an in-house driver delivers BOTH
 * companies' goods on one lorry, and the phone has no company switcher, so a
 * driver is always "in" their base company (HOUZS). The DO status write
 * (PATCH /delivery-orders-mfg/:id/status) scoped to that ACTIVE company and so
 * 404'd a 2990 drop the driver was standing in front of — they could SEE the
 * stop (the board + POD-context reads are cross-company) but could not complete
 * it. A driver's authorization to complete a delivery is "it is crewed to me",
 * not "it is my active company".
 *
 * So for a bypassed driver POD (`bypassPod`), the write acts on the DO's OWN
 * company. `doCompanyIdWhenGranted` is that company_id as read THROUGH the
 * caller's company grant (scopeToAllowedCompanies): null means the DO is in no
 * company this caller is granted, which is a plain `not_your_job` — the grant
 * stays the outer tenancy boundary (nothing leaks to an ungranted company) and
 * the crew-ownership check at the call site is the inner one. Every other caller
 * (`bypassPod` false) stays on the ACTIVE company — isolation unchanged.
 *
 * Pure so it is unit-tested directly; the DB read and the crew check live at the
 * call site in routes/delivery-orders-mfg.ts.
 */
export type PodWriteScope =
  | { readonly kind: "do_company"; readonly companyId: number }
  | { readonly kind: "not_your_job" }
  | { readonly kind: "active" };

export function podWriteScopeCompany(
  bypassPod: boolean,
  doCompanyIdWhenGranted: number | null | undefined,
): PodWriteScope {
  if (!bypassPod) return { kind: "active" };
  const id = Number(doCompanyIdWhenGranted);
  if (Number.isInteger(id) && id > 0) return { kind: "do_company", companyId: id };
  return { kind: "not_your_job" };
}
