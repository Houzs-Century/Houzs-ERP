import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { PosPinCard, type PinStatus } from "../pages/team/PosPinCard";
import { showsPosPinCard } from "../pages/team/posPinEligibility";

export function MobilePosPin({ userId, memberName, companyIds }: { userId: number; memberName: string; companyIds: number[] }) {
  const { user } = useAuth();
  const [shown, setShown] = useState(false);
  const companyKey = companyIds.join(",");

  useEffect(() => {
    let alive = true;
    setShown(false);
    Promise.all([
      api.get<{ companies: { id: number; code: string }[] }>("/api/companies"),
      api.get<PinStatus>(`/api/pos/admin-pin-status/${userId}`),
    ]).then(
      ([list, status]) => {
        if (alive) setShown(showsPosPinCard({ companyIds: companyKey.split(",").map(Number), companies: list.companies, positionSlug: status.positionSlug }));
      },
      (e: unknown) => { console.warn("[team] could not check the POS PIN:", e instanceof Error ? e.message : e); },
    );
    return () => { alive = false; };
  }, [userId, companyKey]);

  if (!shown) return null;
  return (
    <div style={{ marginBottom: 13 }}>
      <PosPinCard userId={userId} memberName={memberName} canManage={user?.id !== userId} pendingSave={false} autoOpen={false} />
    </div>
  );
}
