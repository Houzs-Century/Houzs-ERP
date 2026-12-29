import type { Store } from "./store";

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

/** A line the stand-in book holds. Its key is the stored document's row id times 1000, plus its number. */
type BookLine = { Seq: number; DtlKey: number; ItemCode: string; Desc2: string | null; FromDocDtlKey?: number };
type Sent = { ItemCode?: unknown; Desc2?: unknown; DtlKey?: unknown; Retire?: unknown };

const textOf = (v: unknown): string => (typeof v === "string" ? v : "");
const listOf = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

async function sourceLines(body: Record<string, unknown>, store: Store): Promise<BookLine[]> {
  const keys = listOf<unknown>(body.DtlKeys).map(Number);
  if (keys.length) {
    const held: BookLine[] = [];
    for (const key of keys) {
      const doc = await store.get("ac-doc", Math.floor(key / 1000));
      const line = listOf<BookLine>(doc?.data.lines).find((l) => l.DtlKey === key);
      held.push({ Seq: 0, DtlKey: key, ItemCode: line?.ItemCode ?? "", Desc2: line?.Desc2 ?? null });
    }
    return held;
  }
  const from = listOf<unknown>(body.FromDocNos);
  const docs = from.length ? from : [body.FromDocNo];
  const held: BookLine[] = [];
  for (const docNo of docs) {
    if (typeof docNo !== "string") continue;
    held.push(...listOf<BookLine>((await store.list("ac-doc", docNo))[0]?.data.lines));
  }
  return held;
}

/** The document's lines after this write, as the real service reports them: every line, each with its own key. */
async function writeBook(path: string, docNo: string, body: Record<string, unknown>, store: Store): Promise<BookLine[]> {
  const found = (await store.list("ac-doc", docNo))[0];
  const id = found?.id ?? (await store.add("ac-doc", "", { owner: docNo, next: 0, lines: [] }, null));
  let next = Number(found?.data.next ?? 0);
  const key = () => id * 1000 + ++next;
  let lines: Omit<BookLine, "Seq">[];
  if (path === "/edit") {
    const old = new Map(listOf<BookLine>(found?.data.lines).map((l) => [l.DtlKey, l]));
    const rebuild = body.Rebuild === true;
    lines = listOf<Sent>(body.Lines)
      .filter((l) => !(rebuild && l.Retire === true))
      .map((l) => {
        const kept = rebuild || l.DtlKey == null ? null : Number(l.DtlKey);
        const before = kept === null ? undefined : old.get(kept);
        return {
          DtlKey: kept ?? key(),
          ItemCode: textOf(l.ItemCode) || (before?.ItemCode ?? ""),
          Desc2: textOf(l.Desc2) || (before?.Desc2 ?? null),
        };
      });
  } else if (path === "/create-so" || path === "/create-po") {
    lines = listOf<Sent>(body.Details).map((d) => ({ DtlKey: key(), ItemCode: textOf(d.ItemCode), Desc2: textOf(d.Desc2) || null }));
  } else {
    lines = (await sourceLines(body, store)).map((s) => ({ DtlKey: key(), ItemCode: s.ItemCode, Desc2: s.Desc2, FromDocDtlKey: s.DtlKey }));
  }
  const numbered = lines.map((l, i) => ({ Seq: i + 1, ...l }));
  await store.put(id, { owner: docNo, next, lines: numbered });
  return numbered;
}

export async function accountBookAnswer(request: Request, url: URL, store: () => Store): Promise<Response> {
  if (url.pathname === "/health") return json({ ok: true, book: "DEMO" });
  if (url.pathname === "/ensure-masters") return json({ ok: true, mismatched: [] });
  if (!AC_WRITES.has(url.pathname)) return json({ ok: false, error: "Demo copy: there is no account book to read." }, 404);
  const body = await readJson(request);
  const sent = textOf(body.DocNo) || crypto.randomUUID().slice(0, 8);
  // A change or a cancel names a document the book already holds.
  if (url.pathname === "/cancel") return json({ ok: true, docNo: sent });
  const docNo = url.pathname === "/edit" ? sent : `DEMO-${sent}`;
  return json({ ok: true, docNo, lines: await writeBook(url.pathname, docNo, body, store()) });
}

export async function portalAnswer(): Promise<Response> {
  return json({ ok: true, outcome: "applied", demo: true });
}
