import { Hono } from "hono";
import type { Env } from "../types";
import { requirePermission } from "../middleware/auth";
import { SHARE_REGIONS, issueRegionShareToken, revokeRegionShareTokens, shareRegion } from "../services/regionShare";

/** Office side of the regional (transporter) calendar links: list the regions,
 *  copy a region's link, revoke it. Same permissions as the contractor and
 *  brand links. */
export const regionShare = new Hono<{ Bindings: Env }>();

regionShare.get("/", requirePermission("projects.write"), (c) =>
  c.json({ data: SHARE_REGIONS.map((r) => ({ key: r.key, label: r.label })) })
);

regionShare.post("/:key/share-link", requirePermission("projects.write"), async (c) => {
  const user = c.get("user");
  const region = shareRegion(c.req.param("key"));
  if (!region) return c.json({ error: "Region not found" }, 404);
  const token = await issueRegionShareToken(c.env, region.key, user.id);
  return c.json({ token });
});

regionShare.delete("/:key/share-link", requirePermission("projects.manage"), async (c) => {
  const region = shareRegion(c.req.param("key"));
  if (!region) return c.json({ error: "Region not found" }, 404);
  await revokeRegionShareTokens(c.env, region.key);
  return c.json({ ok: true });
});
