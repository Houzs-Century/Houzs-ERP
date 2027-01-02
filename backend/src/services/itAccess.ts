import { hasPermission, hasPermissionLiterally } from "./permissions";

/**
 * Who may open the IT pages (Change History, AI Usage, OCR): holders of `it.view`.
 *
 * DEV-35 testing switch: while it is false the `*` wildcard does NOT pass, so
 * Owner and Super Admin (system roles, uneditable, always `*`) do not see the
 * pages while the IT Admin role tries them. Set it true at launch and the gate
 * behaves like every other permission gate.
 */
export const IT_PAGES_WILDCARD_PASSES: boolean = true;

export function canViewItPages(granted: ReadonlyArray<string> | ReadonlySet<string>): boolean {
  return IT_PAGES_WILDCARD_PASSES
    ? hasPermission(granted, "it.view")
    : hasPermissionLiterally(granted, "it.view");
}
