// Row lines (documents, parties, item codes) stay out of this public repository's run logs.
// In GitHub Actions they go to ROWS_FILE, which the workflow seals before upload; locally they print.
import fs from "node:fs";
import { guardActive } from "./public-log-guard.mjs";

let kept = 0;

/** True when the rows would be lost: a public log, and no file to keep them in. */
export function rowsGoNowhere() {
  return guardActive() && !process.env.ROWS_FILE;
}

export function detail(line = "") {
  if (!guardActive()) return console.log(line);
  kept++;
  if (process.env.ROWS_FILE) fs.appendFileSync(process.env.ROWS_FILE, `${line}\n`);
}

process.on("exit", () => {
  if (kept) console.log(`::notice::${kept} row line(s) are not printed in this public log. Run with recipient_pubkey to get them as a sealed file.`);
});
