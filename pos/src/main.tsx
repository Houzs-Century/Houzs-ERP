import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { apiWorking } from "./api";
import { MaintenanceStrip } from "./MaintenanceStrip";
import { registerPwa } from "./pwa";
import { pendingSummary } from "./salesStore";
import { syncStatus } from "./sync";
import { SAVED_MS } from "./updater";
import "./app.css";

registerPwa({
  pendingSales: () => pendingSummary().then((p) => p.count),
  working: () => apiWorking(SAVED_MS) || syncStatus().phase === "syncing",
});

const root = document.getElementById("root");
if (root) createRoot(root).render(<StrictMode><MaintenanceStrip /><App /></StrictMode>);
