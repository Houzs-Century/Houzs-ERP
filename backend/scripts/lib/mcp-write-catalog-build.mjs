import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { applyOverride, beforeReader, withoutBinaryKeys, handlerFacts, heuristicTier, moduleOf, parseCsv, parseGates, resolveHandler, routeCallAt, topLevelDecls, WRITE_METHODS } from "./mcp-write-catalog.mjs";

/**
 * Build the catalog from the route matrix's `--locations` output (method, path, file:line), the committed
 * matrix (gates and auth boundary) and the reviewed overrides. Returns the committed catalog and the
 * full rows (with file:line) for the owner's spreadsheet.
 */
export function buildCatalog(backendRoot, locationsCsv) {
  const repoRoot = path.resolve(backendRoot, "..");
  const matrix = parseCsv(fs.readFileSync(path.join(repoRoot, "docs", "generated", "route-capability-matrix.csv"), "utf8"));
  const mHead = matrix[0];
  const col = (n) => mHead.indexOf(n);
  const gatesBy = new Map();
  for (const r of matrix.slice(1)) {
    const key = `${r[col("method")]} ${r[col("path")]} ${r[col("source")]}`;
    gatesBy.set(key, { auth: r[col("auth_boundary")], gates: [r[col("mount_gate")], r[col("router_gate")], r[col("direct_gate")]].filter(Boolean).join(" + ") });
  }
  const overrides = JSON.parse(fs.readFileSync(path.join(backendRoot, "scripts", "mcp-write-overrides.json"), "utf8")).routes;

  const loc = parseCsv(locationsCsv).slice(1).map(([method, p, sourceLine]) => ({ method, path: p, sourceLine }));
  const getPaths = new Set(loc.filter((r) => r.method === "GET").map((r) => r.path));
  const parsed = new Map();
  const parse = (rel) => {
    if (!parsed.has(rel)) {
      const text = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      parsed.set(rel, { sf, decls: topLevelDecls(sf) });
    }
    return parsed.get(rel);
  };

  const openImportFrom = (fromRel, spec) => {
    const base = path.posix.join(path.posix.dirname(fromRel), spec);
    const rel = [`${base}.ts`, `${base}/index.ts`, base].find((f) => fs.existsSync(path.join(repoRoot, f)) && fs.statSync(path.join(repoRoot, f)).isFile());
    return rel ? { ...parse(rel), open: (next) => openImportFrom(rel, next) } : null;
  };
  const seen = new Set();
  const rows = [];
  const badNewLists = [];
  for (const r of loc) {
    if (!WRITE_METHODS.has(r.method)) continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const m = /^(.*):(\d+)$/.exec(r.sourceLine);
    const file = m ? m[1] : r.sourceLine;
    const line = m ? Number(m[2]) : 0;
    const g = gatesBy.get(`${r.method} ${r.path} ${file}`) ?? { auth: "", gates: "" };
    const { sf, decls } = parse(file);
    const call = routeCallAt(sf, line, r.method.toLowerCase());
    const openImport = (spec) => openImportFrom(file, spec);
    const h = call ? resolveHandler(call, decls, openImport) : null;
    const facts = h ? handlerFacts(h.fn, h.sf ?? sf, h.decls ?? decls, h.sf ? (spec) => openImportFrom(h.sf.fileName, spec) : openImport) : handlerFacts(null, sf, decls, null);
    const routeGates = call ? call.arguments.slice(1, -1).map((a) => a.getText(sf)).join(" + ") : "";
    const gates = parseGates(`${g.gates} + ${routeGates}`);
    const t = heuristicTier({ method: r.method, path: r.path, auth: g.auth, binary: facts.binary, body: overrides[key]?.body ?? facts.bodyKeys });
    const base = {
      method: r.method,
      path: r.path,
      file,
      module: moduleOf(r.path),
      gates,
      body: facts.bodyKeys,
      before: beforeReader(r.path, getPaths),
      audit: facts.audit,
      tier: t.tier,
      reason: t.reason,
      ...(facts.soLease ? { soLease: true } : {}),
    };
    const entry = withoutBinaryKeys(applyOverride(base, overrides[key]));
    if (entry.opened) {
      if (g.auth !== "AUTHENTICATED_MIDDLEWARE") badNewLists.push(`${key} (opened, but it has no staff login: ${g.auth || "none"})`);
      if (facts.binary && !entry.plainToo) badNewLists.push(`${key} (opened, but its body is a binary upload)`);
      if (r.path.includes("*")) badNewLists.push(`${key} (opened, but its path is a wildcard: the AI cannot be told which call it hits)`);
    }
    if (entry.inputLists?.length && entry.tier !== "never" && !entry.opened && facts.prunes) badNewLists.push(`${key} (inputLists on a handler that prunes rows${facts.pruneHit ? `: ${facts.pruneHit.trim()}` : ""})`);
    if (entry.newLists?.length && entry.tier !== "never" && (!facts.inserts || (facts.prunes && !overrides[key]?.prunesReviewed))) {
      badNewLists.push(`${key} (inserts ${facts.inserts}, prunes ${facts.prunes}${facts.pruneHit ? `: ${facts.pruneHit.trim()}` : ""})`);
    }
    rows.push({ ...entry, line, auth: g.auth, rawGates: g.gates, readsBody: Boolean(facts.readsBody), inserts: facts.inserts, prunes: facts.prunes, removesRows: facts.removes, removeHit: facts.removeHit });
  }
  rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method < b.method ? -1 : a.method > b.method ? 1 : 0));
  const routes = rows.map(({ line: _l, auth: _a, rawGates: _g, readsBody: _b, inserts: _i, prunes: _p, removesRows: _r, removeHit: _h, ...e }) => e);
  if (badNewLists.length) throw new Error(`newLists is only for a handler that inserts new rows and prunes none, inputLists for one that prunes none:\n${badNewLists.join("\n")}`);
  const unknownOverrides = Object.keys(overrides).filter((k) => !seen.has(k));
  if (unknownOverrides.length) throw new Error(`mcp-write-overrides.json names routes that do not exist:\n${unknownOverrides.join("\n")}`);
  return { catalog: { generatedBy: "backend/scripts/gen-mcp-write-catalog.mjs", routes }, rows };
}

/** Route keys the committed catalog misses, ones that are gone, and ones whose facts (fields, tier, ...) moved. */
export function catalogDrift(committed, fresh) {
  const k = (r) => `${r.method} ${r.path}`;
  const have = new Map((committed.routes ?? []).map((r) => [k(r), r]));
  const now = new Map(fresh.routes.map((r) => [k(r), JSON.parse(JSON.stringify(r))]));
  const changed = [];
  for (const [key, r] of now) {
    const old = have.get(key);
    if (!old) continue;
    const facts = [...new Set([...Object.keys(old), ...Object.keys(r)])].filter((f) => JSON.stringify(old[f]) !== JSON.stringify(r[f]));
    if (facts.length) changed.push(`${key} (${facts.join(", ")})`);
  }
  return { missing: [...now.keys()].filter((x) => !have.has(x)), extra: [...have.keys()].filter((x) => !now.has(x)), changed };
}
