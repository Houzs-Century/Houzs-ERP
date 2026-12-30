/* Puts the invented defect pictures the seed points at into the review copy's
 * own bucket. Run by .github/workflows/review-copy.yml before an apply; by hand,
 * from backend/, with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID:
 *   node scripts/review-copy/upload-pictures.mjs
 *
 * RE-RUN: the same pictures are written over the same keys. */
import "../lib/public-log-guard.mjs";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PICTURES, writePicture } from "./pictures.mjs";

const WRANGLER = fileURLToPath(new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const BUCKET = "houzs-erp-review";
const dir = mkdtempSync(path.join(tmpdir(), "review-pictures-"));
try {
  for (const picture of PICTURES) {
    execFileSync(process.execPath, [WRANGLER, "r2", "object", "put", `${BUCKET}/${picture.key}`,
      "--file", writePicture(dir, picture), "--content-type", "image/png", "--remote"], { cwd: dir, stdio: "inherit" });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
