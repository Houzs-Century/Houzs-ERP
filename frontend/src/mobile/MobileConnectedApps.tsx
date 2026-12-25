import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { formatDate } from "../lib/utils";

type ConnectedApp = { tokenId: string; app: string; connectedAt: string | null; lastUsedAt: string | null };

export function MobileConnectedApps() {
  const me = useQuery({
    queryKey: ["mobile-ai-connected-apps"],
    queryFn: () => api.get<{ apps: ConnectedApp[] }>("/api/mcp-admin/me"),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apps = me.data?.apps ?? [];

  async function disconnect(tokenId: string) {
    setBusy(tokenId);
    setError(null);
    try {
      await api.post("/api/mcp-admin/me/revoke", { tokenId });
      await me.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not disconnect. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section style={{ marginTop: 18 }}>
      <div className="card-t" style={{ marginBottom: 8 }}>My connected apps</div>
      {me.isError && <div role="alert" style={{ color: "var(--red)", fontSize: 12.5 }}>Your connected apps could not be loaded.</div>}
      {error && <div role="alert" style={{ color: "var(--red)", fontSize: 12.5, marginBottom: 8 }}>{error}</div>}
      {!me.isLoading && !me.isError && apps.length === 0 && (
        <div style={{ fontSize: 12, color: "var(--mut)" }}>No AI app is connected to your account.</div>
      )}
      {apps.map((a) => (
        <div key={a.tokenId} className="card" style={{ marginBottom: 8 }}>
          <div className="card-b" style={{ display: "flex", alignItems: "center", gap: 10, padding: 11 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "var(--ink)", overflowWrap: "anywhere" }}>{a.app}</div>
              <div style={{ fontSize: 11, color: "var(--mut)" }}>
                Connected {formatDate(a.connectedAt)} · last used {formatDate(a.lastUsedAt)}
              </div>
            </div>
            <button type="button" className="btn-danger" style={{ width: "auto", flex: "none" }} disabled={busy !== null} onClick={() => void disconnect(a.tokenId)}>
              {busy === a.tokenId ? "Working…" : "Disconnect"}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
