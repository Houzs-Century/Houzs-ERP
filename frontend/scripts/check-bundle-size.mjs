// Bundle-size budget gate.
//
// Runs after `vite build` (see ci.yml). Measures the production JS in
// dist/assets and fails CI when THIS CHANGE makes the bundle materially
// heavier, so a stray `import` of a heavy library into the always-loaded path —
// the thing that actually makes first paint slow — is caught in review instead
// of in production.
//
// HOW IT DECIDES (changed 2026-07-22 — read this before touching a number)
//
// Every metric is compared against a BASELINE measured on the merge base, built
// by the same toolchain in the same CI run (see the "bundle baseline" step in
// .github/workflows/ci.yml). The verdict is the DELTA. Absolute ceilings are
// kept, but demoted: a ceiling can only fail the PR that actually crosses it,
// and when main is already over, the report says so in those words and the PR
// passes. The rules, and the four false failures that forced this, are written
// out in scripts/lib/bundle-verdict.mjs — that file is the specification.
//
// Short version of why: on a `pull_request` event GitHub builds the MERGE with
// main, so every PR inherits main's bundle. An absolute ceiling therefore fails
// whichever PR happens to run after main spends the budget. On 2026-07-21 that
// was #873 — a DOCS-ONLY PR touching `docs/mockups/pdf/*` and zero source files
// — failing `total JS (gzip) 1770.1 KB / 1770.0 KB`, over by 0.1 KB it did not
// and could not have added.
//
// Usage:
//   node scripts/check-bundle-size.mjs                      # ceilings only
//   node scripts/check-bundle-size.mjs --json out.json      # measure, write, exit 0
//   node scripts/check-bundle-size.mjs --baseline base.json # delta vs merge base
//
// Run locally: `npm run build && node scripts/check-bundle-size.mjs`
//
// ---------------------------------------------------------------------------
// Measurement history (kept: the diff is the audit trail)
//
//   baseline 2026-06-13 (after route code-splitting):
//     initial JS gzip  ~84.6 KB  (index 30.9 + react-vendor 53.8)
//     total   JS gzip  ~370  KB
//     largest chunk    ~200  KB raw (Projects)
//
//   2026-06-25 (after the SCM 2990 cutover landed in full):
//     initial JS gzip ~115.5 KB  (index 38.3 + react-vendor 77.3)
//   react-vendor is pure framework — react + react-dom + react-router +
//   @tanstack/react-query — every byte of which is eager by necessity
//   (the QueryClientProvider/Router wrap the whole app). index is the app
//   shell + the route table: the cutover registered ~50 new lazy routes,
//   and while each PAGE is code-split, its lazy() declaration + <Route>
//   live in the always-loaded shell.
//
//   2026-06-30 (lucide tree-shake fix + accumulated drift):
//     initial JS gzip ~118.8 KB  (index 41.5 + react-vendor 77.3)
//     total   JS gzip ~1348 KB
//     largest chunk    ~430 KB raw (xlsx)
//   The lucide-react chunk dropped from ~777 KB raw → ~82 KB after replacing
//   `import * as Lucide` + `lucide-react/dynamicIconImports` in Categories.tsx
//   with named imports + a static ICON_MAP (Rollup can now tree-shake the rest
//   of the icon set out). That removed ~115 KB gzip from total JS.
//
//   2026-07-16 (route prefetch) — read this as a warning about the line above:
//     initial JS gzip ~130.0 KB  (main measured 129.7 on PR #625)
//   The 2026-06-30 bump left ~11 KB of headroom over the 118.8 measured that
//   day. It was GONE: main sat at 129.7 — 99.8% — and nobody bumped or recorded
//   a number on the way up, so the gate had quietly become a tripwire that the
//   next commit, any commit, was going to hit. This one did, at +0.3 KB.
//
//   2026-07-18 (measure what the browser fetches):
//     initial JS gzip ~155 KB, measured from dist/index.html
//   This gate had never counted `lucide` or `vendor`, both of which index.html
//   modulepreloads, so the real eager payload on that same commit was ~269 KB
//   gzip — roughly double what the gate reported PASS on. `vendor` was ~117 KB
//   of it and was almost entirely jspdf's dependency tree, eager only because
//   manualChunks co-located it with @remix-run/router; see vite.config.ts.
//   Fixing the chunking dropped the true figure to ~155 KB and the initial set
//   now comes from the emitted HTML, so this class of drift cannot recur
//   silently.
//
//   2026-07-19: total 1748.9 -> 1753.4 (Fulfillment Costing mobile screen);
//   ceiling 1750 -> 1770, then the same day 1770 -> 1800 after TWO unrelated
//   branches tripped the spent budget within hours of each other.
//
//   2026-07-20: main sat exactly at 1770 and a cosmetic page-titles PR was the
//   one that failed; the already-documented 1800 was finally applied.
//
//   2026-07-21: total on main reached ~1770.0 and docs-only PR #873 failed at
//   1770.1. Four false failures in eight days, four bumps, zero of them the
//   cause. The fifth bump is not the fix — the comparison is.
//
//   2026-07-23 (initial-bundle diet):
//     initial JS gzip ~143.3 KB  (index 58.0 + react-vendor 75.1 + lucide-initial 9.7)
//   Main sat AT the 165.0 ceiling and every entry-touching PR tripped the gate.
//   Three cuts, no behaviour change: (1) the unauthenticated screens code-split
//   behind auth/AuthGate.tsx — a signed-in session never fetches the login/
//   bootstrap/invite UI (~19 KB raw); (2) auth/salesAccess.ts imports
//   COSTING_DISPLAY_ENABLED from its concrete module instead of the
//   @2990s/shared barrel, which had been dragging sofa-build + mfg-pricing +
//   phone + friends (~24 KB raw) into the entry for one boolean; (3) lucide
//   split into lucide-initial ($initial-tagged shell icons, ~27 KB raw) +
//   lucide (route-only icons, now lazy) — the old single group was the union
//   of every icon ANY route uses (~52 KB raw), all eagerly preloaded. Total
//   JS 1753.5 -> 1767.8 (gzip-dictionary cost of the splits, all lazy bytes).

import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { KB, evaluateAll, formatResult, explainResult, VERDICT, REASON } from "./lib/bundle-verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, "..", "dist");

// The built asset directory is vite's build.assetsDir, and it is NOT a
// constant: the 2026-07-31 edge-poison outage moved it "assets" -> "assets2" ->
// "assets3" inside an hour (see frontend/public/_headers), and this gate — which
// had "assets" written into it five times — failed every PR with "no build
// found at .../dist/assets" until the name was chased by hand.
//
// So discover it from the build instead of naming it. dist/index.html's own
// references are the ground truth (they are what the browser fetches); the
// directory scan is the fallback for a dist whose html we cannot read. Same
// reasoning as readInitialChunks below: parse what was emitted, never restate
// build config in a checker.
function resolveAssetsDirName(dir) {
  try {
    const html = readFileSync(join(dir, "index.html"), "utf8");
    const m = html.match(/(?:src|href)="\/([^/"]+)\/[^"]+\.js"/);
    if (m) return m[1];
  } catch {
    // fall through to the scan
  }
  try {
    const scanned = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((name) => {
        try {
          return readdirSync(join(dir, name)).some((f) => f.endsWith(".js"));
        } catch {
          return false;
        }
      });
    if (scanned.length === 1) return scanned[0];
  } catch {
    // fall through to the default
  }
  return "assets";
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : process.argv[i + 1] ?? null;
}
const jsonOut = argValue("--json");
const baselinePath = argValue("--baseline");
const distArg = argValue("--dist");
const distDir = distArg ? distArg : DIST;
const ASSETS_DIR_NAME = resolveAssetsDirName(distDir);
const assetsDir = join(distDir, ASSETS_DIR_NAME);

// The asset directory name is owned by vite.config.ts and RESTATED by hand in
// public/_headers, in two files that cannot see each other. Nothing checked they
// agreed. On 2026-07-31 the name moved twice inside an hour, and a rename that
// missed _headers would silently drop every hashed asset onto the platform
// default cache policy — the condition that made the edge-poison outage as bad
// as it was, arriving with no error anywhere. Assert it against the SHIPPED
// dist/_headers, not public/, so this checks the artifact that actually deploys.
function assertHeadersCoverAssetsDir() {
  const fail = (lines) => {
    console.error(`\n[bundle-size] FAILED on: asset cache policy\n${lines.join("\n")}\n`);
    process.exit(1);
  };
  let headers;
  try {
    headers = readFileSync(join(distDir, "_headers"), "utf8");
  } catch {
    fail([
      `  dist/_headers is missing.`,
      `  frontend/public/_headers must reach the build output, or every cache rule in it is inert.`,
    ]);
  }
  if (new RegExp(`^/${ASSETS_DIR_NAME}/\\*\\s*$`, "m").test(headers)) return;
  const declared = [...headers.matchAll(/^\/(\S+)\/\*\s*$/gm)].map((m) => `/${m[1]}/*`);
  fail([
    `  build.assetsDir is "${ASSETS_DIR_NAME}" but _headers has no "/${ASSETS_DIR_NAME}/*" rule.`,
    `  _headers declares: ${declared.join(", ") || "(none)"}`,
    `  Add the rule to frontend/public/_headers. Without it the hashed bundles ship`,
    `  with the platform default cache policy and nothing anywhere reports it.`,
  ]);
}
assertHeadersCoverAssetsDir();

// Absolute ceilings. KB = 1000 bytes (matches Vite's build output, not 1024).
//
// These are no longer the primary verdict — GROWTH is (see below). A ceiling
// now answers one question only: "is THIS change the one that crosses a line we
// wrote down?". When the merge base is already past it, the run prints
// OVER-ON-MAIN and passes, because failing a PR for growth it did not cause is
// the defect this gate spent four bumps demonstrating.
const CEILINGS = {
  // Always-loaded path: every chunk dist/index.html fetches eagerly. This is
  // what blocks first paint regardless of route. 136 -> 165 on 2026-07-18 when
  // the metric started counting all four eagerly-fetched chunks instead of two
  // (the same build, measured honestly for the first time; the true figure on
  // the old commit was ~269 KB and removing jspdf's tree from the eager path
  // cut it to ~155). Keep tight: a real regression here is a first-paint cost.
  // 165 -> 166 on 2026-09-05: the notification bell (top chrome, always
  // loaded) became the one unread entry point — tabs, announcement rows with
  // inline Acknowledge / Mark read, source tags — for the Announcements
  // redesign (PR #2994), +1.0 KB gzip. Deliberate; the popover body is the
  // next candidate to lazy-load if this ceiling is reached again.
  // 166 -> 167 on 2026-09-08: main sat at 165.8 and the cancellation-approval
  // inbox (PR #3223) added one sidebar entry, one lazy route and one manifest
  // line to the shell — +0.3 KB gzip, no new eager module (its icon is one the
  // shell already loads). The bell popover body is STILL the next diet; this
  // bump buys 1 KB, not a policy.
  // 167 -> 168 on 2026-09-12: main sat at 166.8 and the Finance sidebar
  // regroup (six groups, twelve deep-linked Accounting tabs; docs/bugs/0824)
  // added +0.4 KB to the entry chunk the sidebar lives in. Deliberate: the
  // sidebar is initial by nature. Next candidate to lazy-load is still the
  // same as the note above.
  // 168 -> 169 on 2026-09-14: main sat AT 168.0 and #26 (the source PO beside
  // each goods-receipt / purchase-invoice line, PR #3807) measured +0.1 KB on
  // the entry with NO new eager module — the entry's lazy-chunk map gained one
  // name for the shared LinePoRefLink chunk the five purchase pages import.
  // Any PR adding a shared lazy chunk would have tripped it; the bell popover
  // body is still the diet that buys real room.
  // 169 -> 170 on 2026-09-16: main sat AT 169.0 and the SCM server-side funnel
  // rollout (GRN, PR #4030) added NO eager module — the entry's lazy-chunk map
  // gained one name for the shared useServerColumnFunnels chunk the SCM list
  // pages import. Same shared-lazy-chunk mechanism as the note above; the bell
  // popover body is still the diet that buys real room.
  // 2026-09-28: that diet is done — the bell popover body is its own lazy
  // chunk (components/NotificationBellPopover.tsx), 170.0 -> 168.5 KB on the
  // entry. The ceiling stays at 170: the room is for the next shell change.
  // 170 -> 171 on 2026-10-08: main sat AT 170.0 and the PMS CONTRACT row's
  // 「Request payment」 (PR #4529) added NO eager module — the entry's lazy-chunk
  // map gained names for the shared PaymentRequestForm chunk (the Payment
  // Requests page and the PMS dialogs import it) and the lazy PmsRequestModals
  // chunk, and api/client.ts gained fetchBlob (fetchBlobUrl now reads through
  // it). Same shared-lazy-chunk mechanism as the 09-14 / 09-16 notes.
  // 171 -> 172 on 2026-10-14: main sat at 171.0 and the Houzs POS Admin page
  // (PR #4635) added NO eager module: one lazy() route for /pos-admin in
  // App.tsx and one Sidebar entry (System > POS Admin, the Store icon). The
  // measured delta was +0.2 KB. Same shell-growth mechanism as the notes above.
  // 171 -> 172 on 2026-10-15: main sat at 170,990 bytes, 10 under. PR #4646
  // (supplier sofa pricing headers) added NO eager module; only the lazy
  // SupplierDetail chunk's hashed name changed in the entry's lazy-chunk map,
  // and gzip of the new hash cost a few bytes. Any lazy-page edit could trip it.
  // 172 -> 173 on 2026-10-18: main sat AT 172.0 and the module dashboards
  // (PR #4706) added NO eager module: two lazy() routes (Procurement /
  // Logistic Overview), their manifest lines and four Sidebar entries renamed
  // or added (each module opens with its overview; icons the shell already
  // loads). Measured +0.2 KB on the entry. Same shell-growth mechanism.
  // 173 -> 174 on 2026-10-22: main sat at 172.9 and HC-0002 (PR #4856) added
  // NO eager module — its edits are in lazy chunks only (authed-fetch, the SO /
  // DO detail pages, Service Cases), whose new hashed names in the entry's
  // lazy-chunk map measured +0.1 KB. Same mechanism as 2026-10-15.
  // Employees & Attendance (HC-0125, PR #4812) then added no eager module (a
  // lazy() route, one Sidebar entry, its route label, the phone Punch row):
  // 173.3 KB measured 2026-10-23, under this ceiling.
  // 174 -> 175 on 2026-11-01: main sat at 173.6 and the SCM tab-label fix
  // (PR #5097) added NO eager module — it fills lib/routeLabels.ts (the
  // always-loaded workspace tab strip + breadcrumb) with every /scm section's
  // title so no tab falls through to a bare "Scm", +0.4 KB gzip on the entry.
  // Same shell-DATA mechanism as the notes above; the table was first compacted
  // (a bare string when the list and detail labels match) to hold the growth to
  // the minimum before this bump.
  // 175 -> 176 on 2026-11-03: main sat at 174.9 and the Finance redesign's
  // document pages (batch 4 step 6, PR #5167) added NO eager module — three
  // lazy() routes in App.tsx (/scm/ap-invoices/:id, /scm/supplier-notes/:id,
  // /scm/credit-notes/:id) whose entries in the route table and lazy-chunk map
  // measured +0.2 KB gzip on the entry. Same shell-DATA mechanism as above.
  // 176 -> 177 on 2026-11-03: that bump left main AT the ceiling (176.0 / 176),
  // so the ASSR Driver Info fix (PR #5182) - no eager module, its strings are
  // in no initial chunk - crossed it by ~10 bytes: initial-app 88.88 -> 88.89
  // KB gzip, the renamed lazy-chunk hashes in the entry's map. Any PR touching
  // a lazy page would trip the same way, so one more KB of headroom.
  // 177 -> 178 on 2026-11-03: Finance › Reports became ONE sidebar entry (the
  // owner's Claude Design, batch 6 step 0). The sidebar decides from the report
  // catalog's members whether to show it and where it goes, so the catalog's
  // names, addresses and gates (pages/scm-v2/reports-catalog.ts) and the
  // Accounting tab titles moved from the report pages' lazy chunk into the
  // entry: initial-app 89.05 -> 89.88 KB gzip (main 176.5 -> 177.3). The
  // list's icons and one-line descriptions stayed lazy (reports/
  // reportListLook.ts) — moving them too measured +1.9 KB.
  // 178 -> 179 on 2026-11-08: main sat AT 178.0 again; the Last Mile pin-number
  // change (PR #5395) adds no eager module (LorryCard / FleetDay are lazy) and
  // crossed it by bytes, the renamed lazy-chunk hashes in the entry's map. Same
  // mechanism as the 176 -> 177 bump: one more KB of headroom.
  // 179 -> 180 on 2026-11-09: main sat AT 179.0 again; the GRN-picker per-line
  // PO fix (PR #5496) adds no eager module (PurchaseInvoiceFromGrn and its
  // search helper are lazy) and crossed it by bytes in the merge queue, the
  // renamed lazy-chunk hashes in the entry's map. Same mechanism as above.
  // 180 -> 181 on 2026-11-10: main sat AT 180.0 again; the mouse-wheel guard
  // for number inputs (PR #5553) is loaded by a dynamic import from main.tsx,
  // so its code is not in the entry, but the import stub and the renamed
  // lazy-chunk hashes crossed it by bytes in the merge queue (180.0 -> 180.1).
  // 181 -> 180 on 2026-11-10 (back down, the first decrease): the version of
  // #5553 that merged measured 180.0 -> 176.8 in its own merge-group run
  // (42753729808), and main at 2ced1a5da measures 177.0 in CI (run
  // 42757811936) and in a local build. The extra KB is no longer needed; 3 KB
  // of headroom stays under 180.
  // 180 -> 181 on 2026-11-13: main sat AT 180.0 again (the merge base measured
  // 180.0 in run 43437092863); the Event Commission cards (PR #5716) add no eager
  // module (the page, its model and the report sheet are lazy) and crossed it by
  // bytes, the renamed lazy-chunk hashes in the entry's map: initial-app 93.05 ->
  // 93.08 KB gzip, the same raw size. Same mechanism as the bumps above.
  // 181 -> 182 on 2026-11-23: main sat at 180.9 (the merge base in run
  // 45153890320); the owner's cash-book Daily Bank (PR #5959) adds no eager
  // module (its page, views and hooks are lazy) — one lazy() route in App.tsx,
  // its route label and its Bank & cards sidebar entry: initial 180.9 -> 181.1
  // KB gzip. Same shell-DATA mechanism as the notes above.
  // 182 -> 183 on 2026-11-26: main sat AT 182.0 again (181,995 bytes in a local
  // build of the merge base; 182.0 in run 45822958743); the Daily Bank picture's
  // total bank balance bar (PR #6097) adds no eager module (its code is in the
  // lazy DailyBank chunk) and crossed it by 45 bytes, the renamed lazy-chunk
  // hashes in the entry's map: initial-app 94,599 -> 94,644 bytes gzip. Same
  // mechanism as the bumps above.
  // 183 -> 184 on 2026-12-12: main sat at 182.9 (the merge base in run
  // 48981335187); the AI Connector server PDFs (PR #6510) move five PDF
  // renderers and pdf-qr into shared/ behind lazy wrappers and add no eager
  // module; the new lazy chunks' names in the entry's map crossed it by
  // +0.1 KB gzip. Same mechanism as the bumps above.
  // 184 -> 185 on 2026-12-21: main sat AT 184.0 (183,978 bytes in a local
  // build of the merge base); the Forecast P&L with the Department P&L's tools
  // (PR #6733) adds no eager module (its page, its table and its queries are
  // lazy) and crossed it by 42 bytes, one more shared lazy chunk's name in the
  // entry's map: initial-app 96,444 -> 96,490 bytes gzip. Same mechanism as the
  // bumps above.
  // 185 -> 191 on 2026-12-26: React Router 6.30 -> 7.18 (PR #6897), for its
  // security fixes. The package itself is larger: 183.5 -> 189.2 KB on the
  // merge base, the same through `react-router` and `react-router-dom`.
  // 191 -> 192 on 2026-12-31: main sat at 190.8 in a local build of the branch
  // base; a newer release loading by itself when the person is free (the two new
  // moments in the hook, the bar's Later, the ask before reload) adds +0.9 KB.
  // The busy check itself is lazy.
  INITIAL_JS_GZIP: 192 * KB,
  // Everything the app can lazy-load (users only fetch the routes they visit).
  // A soft guard against unbounded total growth, not a first-paint cost. Left
  // at 1800 deliberately — main is at ~99% of it and RAISING IT AGAIN IS NOT
  // THE FIX. From 2026-07-22 the growth allowance below is what fails a PR, and
  // this number's remaining job is to keep printing OVER-ON-MAIN on every run
  // until someone makes a deliberate decision about the lazy tail on main.
  //
  // WHEN IT DOES GET DECIDED: check INITIAL_JS_GZIP first (if that is healthy,
  // the lazy tail is still lazy and growth here is users paying only for pages
  // they open), then look for a formerly-lazy module that has become eagerly
  // reachable — that is the failure mode this budget exists to catch, and the
  // vite.config manualChunks comment documents the last time it happened.
  TOTAL_JS_GZIP: 1800 * KB,
  // Any single chunk, raw. A route blowing past this should be split. Sized to
  // fit the heaviest vendored lib — xlsx (~430 KB raw), pulled out of the eager
  // `vendor` chunk and loaded only on export.
  MAX_CHUNK_RAW: 600 * KB,
};

// What ONE change is allowed to add, over the merge base. This is the gate now.
//
// Sized from what the failure modes actually look like, measured in this repo:
//   * a new lazy route page      +4 to +8 KB gzip on total, ~+0.1 KB on initial
//   * a shared hook + ~30 imports  +2.8 KB gzip on total  (perf/frontend-audit)
//   * a stray heavy library on the eager path
//                                 +16 KB (lucide) to +117 KB (jspdf tree) gzip
// So: initial +8 KB is roughly 80x a legitimate route registration and half the
// smallest real regression on record — a stray import cannot hide under it.
// Total +60 KB is ~8 new pages in one PR, or one vendored library, which is
// exactly the size of change that should have to say so out loud.
const GROWTH = {
  INITIAL_JS_GZIP: 8 * KB,
  // 2026-09-14: #3818 vendored pdf.js (+97.4 KB gzip, all lazy — loaded on the
  // press that picks a statement .pdf; initial JS +0.0 KB). It went in under a
  // one-PR allowance of 100; the merge base carries it now, so back to 60.
  TOTAL_JS_GZIP: 60 * KB,
  // Per-chunk raw growth. A chunk gaining 100 KB raw without crossing the
  // absolute ceiling is still a route getting out of hand.
  MAX_CHUNK_RAW: 100 * KB,
};

// The chunks that load on first paint no matter which route you hit.
//
// Read out of the built dist/index.html — the entry <script type="module"> plus
// every <link rel="modulepreload">. That IS the eager set by definition: it is
// the list the browser fetches before it knows what route it is on.
//
// This was a hardcoded ["index-", "react-vendor-"] prefix list, and the list
// silently stopped matching reality (see the 2026-07-18 entry above). Parsing
// the emitted HTML costs nothing and cannot drift — change the chunking and this
// follows automatically, which is exactly what the prefix list failed to do.
function readInitialChunks(dir, assetsName = resolveAssetsDirName(dir)) {
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const names = new Set();
  // Both the entry script and the preload links point at /<assetsDir>/<name>.js
  // — the directory is resolved per build, not assumed (see above).
  const escaped = assetsName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of html.matchAll(new RegExp(`(?:src|href)="/${escaped}/([^"]+\\.js)"`, "g"))) {
    names.add(m[1]);
  }
  return names;
}

// Chunk file names carry a content hash, so they are useless as a key across two
// builds. Strip the hash so `Projects-a1b2c3d4.js` on main and
// `Projects-99887766.js` on the PR are recognised as the same chunk.
function chunkKey(name) {
  return name.replace(/-[A-Za-z0-9_]{8,}\.js$/, ".js");
}

function measure(dir) {
  // Resolved per directory, not from the top-level constant: `--dist` and the
  // baseline build can come from a different commit, and during the assets ->
  // assets2 -> assets3 moves the PR and its merge base genuinely disagreed.
  const assetsName = resolveAssetsDirName(dir);
  const assets = join(dir, assetsName);
  let files;
  try {
    files = readdirSync(assets).filter((f) => f.endsWith(".js"));
  } catch {
    throw new Error(`no build found at ${assets} — run \`vite build\` first.`);
  }
  if (files.length === 0) throw new Error(`${assets} has no .js files — build looks empty.`);

  const chunks = files
    .map((name) => {
      const buf = readFileSync(join(assets, name));
      return {
        name,
        key: chunkKey(name),
        raw: statSync(join(assets, name)).size,
        gzip: gzipSync(buf).length,
      };
    })
    .sort((a, b) => b.raw - a.raw);

  let initialChunks;
  try {
    initialChunks = readInitialChunks(dir, assetsName);
  } catch {
    throw new Error(`no index.html at ${dir} — run \`vite build\` first.`);
  }
  if (initialChunks.size === 0) {
    throw new Error(
      `${dir}/index.html references no /${assetsName}/*.js — cannot measure first paint.`,
    );
  }

  for (const chunk of chunks) chunk.initial = initialChunks.has(chunk.name);

  return {
    initialGzip: chunks.filter((c) => c.initial).reduce((s, c) => s + c.gzip, 0),
    totalGzip: chunks.reduce((s, c) => s + c.gzip, 0),
    largestRaw: chunks[0].raw,
    largestName: chunks[0].name,
    chunks: chunks.map(({ name, key, raw, gzip, initial }) => ({ name, key, raw, gzip, initial })),
  };
}

const fmt = (n) => `${(n / KB).toFixed(1).padStart(7)} KB`;

let current;
try {
  current = measure(distDir);
} catch (err) {
  console.error(`[bundle-size] ${err.message}`);
  process.exit(1);
}

// --json: measure and write, nothing else. This is how the merge-base build
// hands its numbers to the run that judges the PR.
if (jsonOut) {
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, `${JSON.stringify(current, null, 2)}\n`);
  console.log(
    `[bundle-size] measured initial ${fmt(current.initialGzip)} total ${fmt(current.totalGzip)} ` +
      `largest ${fmt(current.largestRaw)} raw -> ${jsonOut}`
  );
  process.exit(0);
}

let baseline = null;
let baselineNote = "no merge-base baseline (ceilings enforced absolutely)";
if (baselinePath) {
  try {
    baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
    if (typeof baseline.totalGzip !== "number") throw new Error("missing totalGzip");
    baselineNote = `merge base, from ${baselinePath}`;
  } catch (err) {
    baseline = null;
    baselineNote = `baseline at ${baselinePath} unusable (${err.message}) — ceilings enforced absolutely`;
  }
}

// The largest chunk on main may not be the largest chunk here. Compare like for
// like: the baseline for "largest chunk raw" is that same chunk on main when it
// exists, else main's largest.
function baselineLargestRaw() {
  if (!baseline?.chunks) return baseline?.largestRaw ?? null;
  const same = baseline.chunks.find((c) => c.key === chunkKey(current.largestName));
  return same ? same.raw : baseline.largestRaw;
}

console.log(`\nBundle size report (${assetsDir}/*.js)\n`);
console.log("  chunk                                    raw        gzip");
console.log("  " + "-".repeat(58));
for (const c of current.chunks) {
  console.log(`  ${c.name.padEnd(40)}${fmt(c.raw)}${fmt(c.gzip)}${c.initial ? " [initial]" : ""}`);
}
console.log("  " + "-".repeat(58));

const { results, failed } = evaluateAll([
  {
    label: "initial JS (gzip)",
    current: current.initialGzip,
    baseline: baseline ? baseline.initialGzip : null,
    ceiling: CEILINGS.INITIAL_JS_GZIP,
    growth: GROWTH.INITIAL_JS_GZIP,
  },
  {
    label: "total JS (gzip)",
    current: current.totalGzip,
    baseline: baseline ? baseline.totalGzip : null,
    ceiling: CEILINGS.TOTAL_JS_GZIP,
    growth: GROWTH.TOTAL_JS_GZIP,
  },
  {
    label: "largest chunk (raw)",
    current: current.largestRaw,
    baseline: baseline ? baselineLargestRaw() : null,
    ceiling: CEILINGS.MAX_CHUNK_RAW,
    growth: GROWTH.MAX_CHUNK_RAW,
  },
]);

console.log(`\nBudgets  (baseline: ${baselineNote})\n`);
for (const r of results) console.log(formatResult(r));
console.log(`\n  largest chunk is ${current.largestName}`);

const notes = results.filter((r) => r.reason !== REASON.OK);
if (notes.length > 0) {
  console.log("");
  for (const r of notes) console.log(explainResult(r));
}
console.log("");

if (failed) {
  const causes = results.filter((r) => r.verdict === VERDICT.FAIL).map((r) => r.label).join(", ");
  console.error(`[bundle-size] FAILED on: ${causes}. See the explanation above — it names whether\n` +
    `the growth came from this change or from the merge base.`);
  process.exit(1);
}
console.log("[bundle-size] within budget.\n");
