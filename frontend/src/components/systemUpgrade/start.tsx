import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SystemUpgrade, UPGRADE_KEY } from "./SystemUpgrade";
import { startUpgradeState } from "./upgradeState";

/** Its own small tree: it must show over the sign-in page, the phone app and the public pages, and still work if the app itself cannot draw. */
export function startSystemUpgrade(): void {
  const client = new QueryClient();
  startUpgradeState(() => void client.refetchQueries({ queryKey: UPGRADE_KEY }, { cancelRefetch: false }));
  const host = document.createElement("div");
  host.setAttribute("data-system-upgrade", "");
  document.body.append(host);
  createRoot(host).render(
    <QueryClientProvider client={client}>
      <SystemUpgrade />
    </QueryClientProvider>,
  );
}
