#!/usr/bin/env node
/* ---------------------------------------------------------------------------
   pos2990-vendor.mjs — keeps the ERP's copy of 2990's commission code equal to
   2990's POS.

   owner 2026-12-09 (his pick B): 2990's commission settings live once, in the
   2990 POS, and the ERP and the POS run the same maths and screens. The ERP
   carries byte copies of the POS files, listed with their sha256 in
   frontend/src/vendor/pos2990/manifest.json. A copy may differ from the POS
   only by a `replace` entry the manifest declares (the ERP's own API address).

     --check-upstream      compare the manifest with 2990's main branch
                           (scheduled workflow pos2990-vendor-drift.yml); exit 1
                           when the POS changed a file, so the ERP is re-copied
     --sync <2990s dir>    re-copy every listed file from a local 2990s
                           checkout, apply the replacements and rewrite the
                           hashes; refuses when a replacement no longer applies

   The local side (ERP copies == manifest) is checked by
   frontend/src/vendor/pos2990/manifest.test.ts on every PR.

   RE-RUN: --check-upstream reads only; --sync writes the listed files and the
   manifest and nothing else. Prints file paths and hashes, never contents.
   --------------------------------------------------------------------------- */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST = path.join(ROOT, "frontend/src/vendor/pos2990/manifest.json");
const RAW = "https://raw.githubusercontent.com";

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
}

/** Exactly-once replace, or throw: a replacement that matches twice or not at
 *  all means the copy no longer has the shape the manifest describes. */
export function replaceOnce(text, from, to, where) {
  const first = text.indexOf(from);
  if (first < 0 || text.indexOf(from, first + 1) >= 0) {
    throw new Error(`${where}: the declared replacement must match exactly once`);
  }
  return text.slice(0, first) + to + text.slice(first + from.length);
}

async function checkUpstream() {
  const manifest = readManifest();
  const drifted = [];
  for (const f of manifest.files) {
    const url = `${RAW}/${manifest.repo}/${manifest.branch}/${f.source}`;
    const res = await fetch(url);
    if (res.status === 404) {
      drifted.push(`${f.source} (not on ${manifest.branch}: moved or deleted in the POS)`);
      continue;
    }
    if (!res.ok) {
      console.error(`REFUSING: ${f.source} answered HTTP ${res.status}; no verdict.`);
      process.exit(2);
    }
    const got = sha256(await res.text());
    if (got !== f.sha256) drifted.push(`${f.source} (manifest ${f.sha256.slice(0, 12)}, main ${got.slice(0, 12)})`);
  }
  if (drifted.length > 0) {
    console.error(`2990's POS changed ${drifted.length} of ${manifest.files.length} vendored files. Re-copy with --sync:`);
    for (const d of drifted) console.error(`  ${d}`);
    process.exit(1);
  }
  console.log(`OK: all ${manifest.files.length} vendored files match ${manifest.repo}@${manifest.branch}.`);
}

function sync(posDir) {
  const manifest = readManifest();
  for (const f of manifest.files) {
    const source = fs.readFileSync(path.join(posDir, f.source), "utf8");
    let copy = source;
    for (const r of f.replace ?? []) copy = replaceOnce(copy, r.pos, r.erp, f.path);
    fs.mkdirSync(path.dirname(path.join(ROOT, f.path)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, f.path), copy);
    f.sha256 = sha256(source);
  }
  fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Synced ${manifest.files.length} files from ${posDir}.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [mode, arg] = process.argv.slice(2);
  if (mode === "--check-upstream") await checkUpstream();
  else if (mode === "--sync" && arg) sync(path.resolve(arg));
  else {
    console.error("usage: node scripts/pos2990-vendor.mjs --check-upstream | --sync <2990s checkout>");
    process.exit(2);
  }
}
