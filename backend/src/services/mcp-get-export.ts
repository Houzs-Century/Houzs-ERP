import { classifyPath } from "./mcp-access";
import { filePart, partArg, type FileItem } from "./mcp-file-parts";
import type { FetchedFile } from "./mcp-get-document";

/** The ERP's own download buttons (CSV exports and printouts) the AI may fetch as the person (owner 2026-12-16: close the MCP coverage gaps). */
export const EXPORT_ROUTES: readonly { pattern: RegExp; what: string; query: readonly string[] }[] = [
  { pattern: /^\/api\/scm\/accounting\/settlement\/batches\/[\w-]+\/export$/, what: "a card settlement batch as a spreadsheet", query: [] },
  { pattern: /^\/api\/assr\/[\w-]+\/timeline\.csv$/, what: "a service case's timeline as CSV", query: [] },
  { pattern: /^\/api\/assr\/export\.csv$/, what: "the service case list as CSV", query: ["status", "stage", "exclude_stage", "search", "include_archived", "archived_only"] },
  { pattern: /^\/api\/assr-print\/[\w-]+$/, what: "a service case printout", query: [] },
  { pattern: /^\/api\/projects-print\/[\w-]+$/, what: "a project printout", query: [] },
  { pattern: /^\/api\/fleet-breakdown-files\/[\w-]+\/file$/, what: "a lorry breakdown's file", query: [] },
  { pattern: /^\/api\/fleet-work-order-files\/[\w-]+\/file$/, what: "a lorry work order's file", query: [] },
  { pattern: /^\/api\/memos\/[\w-]+\/file$/, what: "a registered memo's file", query: [] },
  { pattern: /^\/api\/sales\/entries\/export$/, what: "the sales entries as a spreadsheet", query: ["status", "date_from", "date_to", "search", "project_id", "include_archived"] },
  { pattern: /^\/api\/scm\/scan-gr\/check\/[\w-]+\/file$/, what: "a scanned delivery note", query: [] },
  { pattern: /^\/api\/scm\/scan-pi\/check\/[\w-]+\/file$/, what: "a scanned supplier invoice", query: [] },
];

export type ExportReply = { text: string; isError: boolean; status: number; note: string; target: string; attached: FileItem[] };

const nameOf = (path: string, contentType: string, disposition: string | null): string => {
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? "");
  if (m) return decodeURIComponent(m[1]);
  const ext = contentType.includes("csv") ? "csv" : contentType.includes("pdf") ? "pdf" : contentType.includes("sheet") ? "xlsx" : "bin";
  return `${path.split("/").filter(Boolean).slice(-2).join("-").replace(/\.[a-z]+$/i, "")}.${ext}`;
};

/** get_export: one listed download, fetched as the person through the ERP's own route; the file comes back in the reply, in 10 MB parts. */
export async function runGetExport(fetchFile: (path: string) => Promise<FetchedFile & { disposition?: string | null }>, rawPath: string, queryIn: unknown, partIn: unknown): Promise<ExportReply> {
  const target = `export:${rawPath}`.slice(0, 200);
  const fail = (text: string, status: number, note: string): ExportReply => ({ text, isError: true, status, note, target, attached: [] });
  const d = classifyPath(rawPath);
  if (!d.ok) return fail(d.reason, 400, "blocked path");
  const route = EXPORT_ROUTES.find((r) => r.pattern.test(d.path));
  if (!route) return fail(`Not a download the AI can fetch. Downloads: ${EXPORT_ROUTES.map((r) => r.what).join("; ")}.`, 404, "not an export");
  const part = partArg(partIn);
  if (part === null) return fail("part is a whole number from 1.", 400, "bad part");
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(queryIn && typeof queryIn === "object" ? (queryIn as Record<string, unknown>) : {})) {
    if (!route.query.includes(k)) return fail(`${k} is not a filter of this download. Filters: ${route.query.join(", ") || "none"}.`, 400, "bad query");
    if (typeof v === "string" || typeof v === "number") qs.set(k, String(v));
  }
  const path = d.path + (qs.toString() ? `?${qs.toString()}` : "");
  const got = await fetchFile(path);
  if (got.status === 401 || got.status === 403) return fail("Not available to your role: you do not have permission for this download in the ERP.", got.status, "no permission");
  if (got.status !== 200) return fail(`The download could not be made (HTTP ${got.status}).`, got.status, `export HTTP ${got.status}`);
  const mime = (got.contentType.split(";")[0] || "application/octet-stream").trim().toLowerCase();
  const sent = await filePart({ bytes: got.body, fileName: nameOf(d.path, mime, got.disposition ?? null), mimeType: mime, uriKind: "export", uriId: d.path.split("/").filter(Boolean).join("-"), part, callFor: (k) => `get_export {path: "${d.path}", part: ${k}}` });
  if (!sent.ok) return fail(sent.message, sent.status, `export ${got.body.byteLength}B refused`);
  return { text: JSON.stringify({ ...sent.meta, what: route.what }), isError: false, status: 200, note: sent.note, target, attached: [sent.item] };
}
