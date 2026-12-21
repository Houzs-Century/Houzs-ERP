import { scopedEmployeeIds } from "./hr-confirmer-scope";

export type ReviewRefusal = { status: 403 | 404; body: { error: string; message: string } };

/**
 * Who may approve or reject an HR request (overtime, make-up punch, leave) for
 * `employeeId` (security audit ERP-16, 2026-12-15): never the reviewer's own
 * request unless they hold `*`, and a scoped confirmer only for their pinned
 * employees (`scopedEmployeeIds`). Returns the refusal, or null.
 */
export function hrReviewRefusal(
  reviewer: { userId: number; ownEmployeeId: number | null; wildcard: boolean },
  employeeId: number,
): ReviewRefusal | null {
  const scope = scopedEmployeeIds(reviewer.userId);
  if (scope && !scope.has(employeeId)) {
    return { status: 404, body: { error: "not_found", message: "That request is gone or already reviewed." } };
  }
  if (!reviewer.wildcard && reviewer.ownEmployeeId != null && reviewer.ownEmployeeId === employeeId) {
    return { status: 403, body: { error: "own_request", message: "You cannot approve or reject your own request. Ask another approver." } };
  }
  return null;
}
