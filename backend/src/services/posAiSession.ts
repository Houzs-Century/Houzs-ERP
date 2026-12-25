import type { AuthUser, SessionOrigin } from "./auth";

/**
 * The session of the 2990's AI Connector (Houzs-IT/2990s, `api.2990shome.com/mcp`): Claude or ChatGPT working as the
 * one member who connected it, through the APIs their 2990's POS uses (owner 2026-12-25, "every button in the POS").
 * Minted at POST /api/pos/connector-login, stamped origin 'pos_ai', and held to POS_AI_READS and POS_AI_WRITES on
 * both auth paths. Each route still applies its own permission, company and price checks.
 */
export const SESSION_ORIGIN_POS_AI: SessionOrigin = "pos_ai";

/** A rolling window: each use past its half pushes the end back again. One nobody uses ends by itself. */
export const POS_AI_SESSION_SECONDS = 60 * 60 * 24 * 90;

/** What it may read: a prefix, matched on a path segment. */
export const POS_AI_READS: readonly string[] = [
  "/api/it-support",
  "/api/pos/sales-stats",
  "/api/scm/addons",
  "/api/scm/categories",
  "/api/scm/delivery-fees",
  "/api/scm/fabric-colours",
  "/api/scm/fabric-library",
  "/api/scm/fabric-tier-addon",
  "/api/scm/fabric-tracking",
  "/api/scm/free-item-campaigns",
  "/api/scm/inventory/warehouses",
  "/api/scm/localities",
  "/api/scm/maintenance-config",
  "/api/scm/mfg-products",
  "/api/scm/mfg-sales-orders",
  "/api/scm/model-free-gifts",
  "/api/scm/personal-quick-picks",
  "/api/scm/pos-cart",
  "/api/scm/pos-pools",
  "/api/scm/product-models",
  "/api/scm/pwp-codes",
  "/api/scm/pwp-rules",
  "/api/scm/quotes",
  "/api/scm/sales-analysis",
  "/api/scm/so-dropdown-options",
  "/api/scm/sofa-quick-picks",
  "/api/scm/special-addons",
  "/api/scm/staff",
  "/api/scm/state-warehouse-mappings",
  "/api/scm/upgrade-prices",
  "/api/scm/venues",
];

/** Every change the 2990's POS makes, and no other: method and path, `:x` being one path segment. */
export const POS_AI_WRITES: readonly string[] = [
  "POST /api/scm/mfg-sales-orders",
  "PATCH /api/scm/mfg-sales-orders/:docNo",
  "POST /api/scm/mfg-sales-orders/:docNo/items",
  "POST /api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-update",
  "POST /api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-swap",
  "POST /api/scm/mfg-sales-orders/:docNo/items/:itemId/tbc-swap-sofa",
  "POST /api/scm/mfg-sales-orders/:docNo/payments",
  "POST /api/scm/slips/init",
  "POST /api/scm/slips/:session/upload",
  "POST /api/scm/slips/:session/confirm",
  "PUT /api/scm/pos-cart",
  "POST /api/scm/quotes",
  "PATCH /api/scm/quotes/:id",
  "PATCH /api/scm/quotes/:id/cancel",
  "POST /api/scm/pwp-codes/reserve",
  "DELETE /api/scm/pwp-codes/reserve",
  "POST /api/scm/personal-quick-picks",
  "DELETE /api/scm/personal-quick-picks/:id",
  "POST /api/scm/sofa-quick-picks",
  "DELETE /api/scm/sofa-quick-picks/:id",
  "POST /api/scm/pos-pools/sofa-combos",
  "PUT /api/scm/pos-pools/sofa-combos/:id",
  "DELETE /api/scm/pos-pools/sofa-combos/:id",
  "POST /api/scm/mfg-products",
  "PATCH /api/scm/mfg-products/:id",
  "DELETE /api/scm/mfg-products/:id",
  "PATCH /api/scm/product-models/:id",
  "POST /api/scm/product-models/:id/photo",
  "DELETE /api/scm/product-models/:id/photo",
  "POST /api/scm/maintenance-config/changes",
  "POST /api/scm/maintenance-config/sofa-compartments/rename",
  "POST /api/scm/maintenance-config/sofa-compartments/:code/photo",
  "DELETE /api/scm/maintenance-config/sofa-compartments/:code/photo",
  "PATCH /api/scm/fabric-tracking/pos-sofa-tier",
  "PATCH /api/scm/fabric-tracking/:id/tier",
  "PATCH /api/scm/fabric-tracking/:id/series",
  "PATCH /api/scm/fabric-tracking/:id/description",
  "PATCH /api/scm/fabric-tracking/:id/supplier-code",
  "DELETE /api/scm/fabric-tracking/:id",
  "PATCH /api/scm/fabric-library/:id/tier",
  "PATCH /api/scm/fabric-tier-addon",
  "PUT /api/scm/fabric-tier-addon/special",
  "DELETE /api/scm/fabric-tier-addon/special/:modelId",
  "PUT /api/scm/fabric-tier-addon/compartment-special",
  "DELETE /api/scm/fabric-tier-addon/compartment-special/:compartmentId",
  "POST /api/scm/upgrade-prices",
  "DELETE /api/scm/upgrade-prices/:id",
  "POST /api/scm/special-addons",
  "PATCH /api/scm/special-addons/:id",
  "DELETE /api/scm/special-addons/:id",
  "POST /api/scm/addons",
  "PATCH /api/scm/addons/:id",
  "DELETE /api/scm/addons/:id",
  "PATCH /api/scm/delivery-fees",
  "PUT /api/scm/delivery-fees/special",
  "DELETE /api/scm/delivery-fees/special/:id",
  "POST /api/scm/pwp-rules",
  "PATCH /api/scm/pwp-rules/:id",
  "DELETE /api/scm/pwp-rules/:id",
  "PUT /api/scm/model-free-gifts",
  "DELETE /api/scm/model-free-gifts/:modelId",
  "POST /api/scm/free-item-campaigns",
  "PATCH /api/scm/free-item-campaigns/:id",
  "DELETE /api/scm/free-item-campaigns/:id",
  "POST /api/scm/so-dropdown-options",
  "PATCH /api/scm/so-dropdown-options/:id",
  "DELETE /api/scm/so-dropdown-options/:id",
  "POST /api/scm/venues",
  "PATCH /api/scm/venues/:id",
  "DELETE /api/scm/venues/:id",
  "POST /api/scm/localities",
  "PATCH /api/scm/localities/:id",
  "DELETE /api/scm/localities/:id",
  "PUT /api/scm/state-warehouse-mappings/:state",
  "DELETE /api/scm/state-warehouse-mappings/:state",
  "POST /api/it-support/tickets",
  "POST /api/it-support/tickets/:code/replies",
  "POST /api/it-support/tickets/:code/confirm",
];

const WRITE_PATTERNS = POS_AI_WRITES.map((w) => {
  const [method, path] = w.split(" ");
  return { method, pattern: new RegExp(`^${path.replace(/:[A-Za-z]+/g, "[^/]+")}$`) };
});

/** May a 'pos_ai' session make this request at all? */
export function posAiSessionAllows(method: string, path: string): boolean {
  const verb = method.toUpperCase();
  const at = path.replace(/\/+$/, "");
  if (verb === "GET" || verb === "HEAD") return POS_AI_READS.some((p) => at === p || at.startsWith(`${p}/`));
  return WRITE_PATTERNS.some((w) => w.method === verb && w.pattern.test(at));
}

export const POS_AI_SESSION_REFUSAL = "The 2990's AI Connector opens what the 2990's POS opens, and nothing else.";

/** Whose sign-in may ask for one: a member's own, by email or at the POS PIN door. Never "view as", another AI's, or a crew PIN. */
export function mayOpenPosAiSession(user: Pick<AuthUser, "id" | "impersonator">, sessionOrigin: string | null | undefined): boolean {
  return user.id > 0 && !user.impersonator && (sessionOrigin == null || sessionOrigin === "pos");
}
