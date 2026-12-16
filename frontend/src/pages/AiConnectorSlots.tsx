import { lazy, Suspense } from "react";

/** What every AI Connector area panel knows about the signed-in person. */
export type AiConnectorViewer = { allowed: boolean; isAdmin: boolean };

/** The four work areas that add panels to System › AI Connector. */
export type AiConnectorArea = "quality" | "write" | "approvals" | "proactive";

const PANELS = {
  quality: lazy(() => import("./AiConnectorQualityPanel").then((m) => ({ default: m.AiConnectorQualityPanel }))),
  write: lazy(() => import("./AiConnectorWritePanel").then((m) => ({ default: m.AiConnectorWritePanel }))),
  approvals: lazy(() => import("./AiConnectorApprovalsPanel").then((m) => ({ default: m.AiConnectorApprovalsPanel }))),
  proactive: lazy(() => import("./AiConnectorProactivePanel").then((m) => ({ default: m.AiConnectorProactivePanel }))),
};

/** One work area's panel, loaded on demand; renders nothing until that area has one. */
export function AiConnectorSlot({ area, viewer }: { area: AiConnectorArea; viewer: AiConnectorViewer }) {
  const Panel = PANELS[area];
  return (
    <Suspense fallback={null}>
      <Panel viewer={viewer} />
    </Suspense>
  );
}
