import { Hono } from "hono";
import type { Env } from "../types";
import { listWrongAnswers } from "../services/mcp-store";
import { isMcpAdmin } from "./mcp";

type HonoEnv = { Bindings: Env };

const app = new Hono<HonoEnv>();

app.get("/", async (c) => {
  const u = c.get("user");
  if (c.get("sessionOrigin") || u.impersonator) return c.json({ error: "Only you can see this, signed in to Houzs ERP yourself." }, 403);
  const everyone = isMcpAdmin(u);
  const companies = c.get("companies") ?? [];
  const allowed = new Set(c.get("allowedCompanyIds") ?? []);
  const codes = companies.length ? companies.filter((co) => allowed.has(co.id)).map((co) => co.code) : null;
  return c.json({ everyone, rows: await listWrongAnswers(c.env.DB, everyone ? null : u.id, 100, everyone ? codes : null) });
});

/** Activity > Wrong answers: staff see their own report_wrong_answer rows, the AI Connector admin sees everyone's in the companies they are granted; never through an AI token or a view-as session. */
export default app;
