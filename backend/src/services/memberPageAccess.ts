
import {
  fullAccessMap,
  pageAccessFromPermissions,
  resolvePositionAccessFromRows,
  isValidPageKey,
  isValidAccessLevel,
  type AccessLevel,
} from "./pageAccess";
import { resolvePositionPolicy } from "./positionPolicy";
import { isScmFinanceArea } from "./scmAreaEnforced";
import type { PositionPolicyRow } from "./positionPolicyRows";

export interface MemberPageAccessInput {
  permissionsSet: ReadonlySet<string>;
  positionId: number | null;
  positionName: string | null;
  departmentName: string | null;
  positionPolicy: PositionPolicyRow | null;
  roleRows: ReadonlyArray<{ page_key: string; level: string }>;
}

export interface MemberPageAccessResult {
  pageAccess: Record<string, AccessLevel>;
  scmL2Configured: boolean;
  scmFinanceConfigured: boolean;
}

function hasValidRow(
  rows: ReadonlyArray<{ page_key: string; level: string }>,
  match: (r: { page_key: string; level: string }) => boolean,
): boolean {
  return rows.some((r) => isValidPageKey(r.page_key) && isValidAccessLevel(r.level) && match(r));
}

export function resolveMemberPageAccess(input: MemberPageAccessInput): MemberPageAccessResult {
  if (input.permissionsSet.has("*")) {
    return { pageAccess: fullAccessMap(), scmL2Configured: false, scmFinanceConfigured: false };
  }

  const hasRows = input.roleRows.length > 0;

  if (input.positionId != null) {
    const policy = resolvePositionPolicy(
      { position_name: input.positionName, department_name: input.departmentName },
      input.positionPolicy,
    );
    const financeRows = policy.cohort === "full"
      && input.positionPolicy?.cohort !== "god"
      && hasValidRow(input.roleRows, (r) => isScmFinanceArea(r.page_key));
    return {
      pageAccess: hasRows ? resolvePositionAccessFromRows(input.roleRows) : policy.pageAccess,
      scmL2Configured: policy.scmConfigured,
      scmFinanceConfigured: policy.scmConfigured || financeRows,
    };
  }

  if (hasRows) {
    const pageAccess = resolvePositionAccessFromRows(input.roleRows);
    const scmL2Configured = hasValidRow(
      input.roleRows,
      (r) => r.page_key.startsWith("scm") && r.level !== "none",
    );
    return { pageAccess, scmL2Configured, scmFinanceConfigured: scmL2Configured };
  }
  return {
    pageAccess: pageAccessFromPermissions(input.permissionsSet),
    scmL2Configured: false,
    scmFinanceConfigured: false,
  };
}
