const json = (body: unknown, status = 200) => Response.json(body, { status });

const readJson = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Accepted, then delivered. Nothing is sent. */
export async function mailAnswer(request: Request, url: URL): Promise<Response> {
  if (request.method === "POST" && url.pathname === "/emails") return json({ id: `demo-${crypto.randomUUID()}` });
  const id = url.pathname.split("/")[2] ?? "";
  return json({ message_id: `<${id}@review.invalid>`, last_event: "delivered" });
}

const AC_WRITES = new Set([
  "/create-so", "/create-po", "/so-to-do", "/so-to-po", "/po-to-gr", "/do-to-iv", "/gr-to-pi", "/cancel", "/edit",
]);

export async function accountBookAnswer(request: Request, url: URL): Promise<Response> {
  if (url.pathname === "/health") return json({ ok: true, book: "DEMO" });
  if (url.pathname === "/ensure-masters") return json({ ok: true, mismatched: [] });
  if (!AC_WRITES.has(url.pathname)) return json({ ok: false, error: "Demo copy: there is no account book to read." }, 404);
  const body = await readJson(request);
  const docNo = typeof body.DocNo === "string" && body.DocNo ? body.DocNo : crypto.randomUUID().slice(0, 8);
  return json({ ok: true, docNo: `DEMO-${docNo}` });
}

export async function portalAnswer(): Promise<Response> {
  return json({ ok: true, outcome: "applied", demo: true });
}
