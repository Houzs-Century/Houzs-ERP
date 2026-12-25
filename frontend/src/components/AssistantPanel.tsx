import { lazy } from "react";
import { useAssistantPanel } from "./AssistantPanelContext";
import { LazySlot } from "./LazySlot";

const Body = lazy(() => import("./AssistantPanelBody"));

/** The assistant's floating panel. Its code loads the first time it opens, so it stays out of the startup bundle. */
export function AssistantPanel() {
  const { open } = useAssistantPanel();
  if (!open) return null;
  return <LazySlot resetKey="assistant-panel" fallback={null}><Body /></LazySlot>;
}
