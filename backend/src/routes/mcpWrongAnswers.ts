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
  return c.json({ everyone, rows: await listWrongAnswers(c.env.DB, everyone ? null : u.id) });
});

/** Activity > Wrong answers: staff see their own report_wrong_answer rows, the AI Connector admin sees everyone's; never through an AI token or a view-as session. */
export default app;
