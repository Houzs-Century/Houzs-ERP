const HEADER = "X-System-Upgrade";

let closed = false;
const listeners = new Set<() => void>();

/** True while the ERP answers that it is under maintenance. Selling does not depend on it. */
export const erpUnderMaintenance = (): boolean => closed;

export function onMaintenance(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Every answer of the ERP says it: a refusal by the maintenance gate closes, any answer of the ERP itself opens again. */
export function noteAnswer(response: Response): void {
  const now = response.headers.get(HEADER) === "closed";
  const fromErp = now || (response.headers.get("Content-Type") ?? "").includes("application/json");
  if (!fromErp || now === closed) return;
  closed = now;
  for (const fn of listeners) fn();
}
