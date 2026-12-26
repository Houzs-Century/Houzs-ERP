import { useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { STOP_LINK, portalCaseUrl, stopPortalLinks, type PortalLinkKind } from "../lib/assrPortalLinks";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import { useNotify } from "../vendor/scm/components/NotifyDialog";

export function MobileCaseLinks({ caseId, caseNo, portalToken, onPrint, onChanged }: {
  caseId: number;
  caseNo: string;
  portalToken: string | null;
  onPrint: () => void;
  onChanged: () => void;
}) {
  const { can } = useAuth();
  const confirm = useConfirm();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const canWrite = can("service_cases.write");

  const share = async (label: string, url: string) => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(url);
      await notify({ title: `${label} copied`, body: url });
    } catch {
      await notify({ title: label, body: url });
    }
  };

  const run = async (failTitle: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      await notify({ title: failTitle, body: e instanceof Error ? e.message : "Try again." });
    } finally {
      setBusy(false);
    }
  };

  const portal = () => run("Portal link failed", async () => {
    const token = portalToken ?? (await api.post<{ token: string }>(`/api/assr/${caseId}/track-link`)).token;
    if (!portalToken) onChanged();
    await share("Portal link", portalCaseUrl(caseNo, token));
  });

  const sales = () => run("Sales link failed", async () => {
    const r = await api.post<{ token: string }>(`/api/assr/${caseId}/sales-link`);
    await share("Sales link", portalCaseUrl(caseNo, r.token));
  });

  const stop = async (kind: PortalLinkKind) => {
    const words = STOP_LINK[kind];
    if (!(await confirm({ title: words.title, body: words.body, confirmLabel: "Stop this link", danger: true }))) return;
    await run("Couldn't stop the link", async () => {
      await stopPortalLinks(caseId, kind);
      onChanged();
      await notify({ title: "Link stopped", body: words.done });
    });
  };

  const canPortal = !!portalToken || canWrite;
  return (
    <>
      <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
        <button type="button" onClick={onPrint} className="tinybtn" style={{ flex: 1, padding: 9 }}>Print copy</button>
        <button type="button" onClick={() => void portal()} disabled={!canPortal} className="tinybtn" style={{ flex: 1, padding: 9, opacity: canPortal ? 1 : 0.5 }}>Portal link</button>
        <button type="button" onClick={() => void sales()} className="tinybtn" style={{ flex: 1, padding: 9 }}>Sales link</button>
      </div>
      {canWrite && (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <button type="button" onClick={() => void stop("customer")} disabled={busy} className="tinybtn" style={{ flex: 1, padding: 9 }}>Stop customer link</button>
          <button type="button" onClick={() => void stop("supplier")} disabled={busy} className="tinybtn" style={{ flex: 1, padding: 9 }}>Stop supplier link</button>
        </div>
      )}
    </>
  );
}
