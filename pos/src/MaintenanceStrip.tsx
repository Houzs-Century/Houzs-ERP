import { useSyncExternalStore } from "react";
import { erpUnderMaintenance, onMaintenance } from "./maintenance";

/** On every screen of the till while the ERP is closed. It never covers the till: selling goes on. */
export function MaintenanceStrip() {
  const closed = useSyncExternalStore(onMaintenance, erpUnderMaintenance);
  if (!closed) return null;
  return (
    <div className="banner offline maintenance" role="status">
      <span>
        ERP is under maintenance. You can keep selling. Bills are kept on this device and sent later.
        <span lang="zh">ERP 维护中，可以照常卖。单据会先存在这台机，之后自动上传。</span>
      </span>
    </div>
  );
}
