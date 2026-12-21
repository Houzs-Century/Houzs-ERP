import type { ReactNode } from "react";
import { NO_PERMISSION_TIP } from "../lib/pi-payment-path";

/**
 * Wraps a control the user may not use. A disabled button fires no hover, so
 * the tooltip sits on this span instead; the child must be passed `disabled`.
 */
export function NoPermissionTip({ blocked, className, children }: { blocked: boolean; className?: string; children: ReactNode }) {
  if (!blocked) return <>{children}</>;
  return (
    <span title={NO_PERMISSION_TIP} data-no-permission="" className={`inline-flex cursor-not-allowed [&>*]:pointer-events-none ${className ?? ""}`}>
      {children}
    </span>
  );
}
