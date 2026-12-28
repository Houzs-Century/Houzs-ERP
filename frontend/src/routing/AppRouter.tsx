import type { ReactNode } from "react";
import { BrowserRouter } from "react-router-dom";

/**
 * The router of the whole app. Page changes apply at once, in the same step as
 * the state set beside them: a sign-out that also passes on its reason would
 * otherwise lose the reason to the plain redirect to the sign-in page.
 */
export function AppRouter({ children }: { children: ReactNode }) {
  return <BrowserRouter useTransitions={false}>{children}</BrowserRouter>;
}
