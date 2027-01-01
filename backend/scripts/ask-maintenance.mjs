#!/usr/bin/env node
// Asks the ERP whether it is open, before a job that writes to it starts.
// Prints run=true or run=false for GITHUB_OUTPUT. It reads one address and writes nothing.
import { appendFileSync } from "node:fs";
import { mayStart } from "./lib/maintenance-window.mjs";

const address = process.env.ERP_STATUS_URL;
const minutes = Number(process.env.JOB_MINUTES);
if (!address || !(minutes > 0)) throw new Error("ERP_STATUS_URL and JOB_MINUTES must be set");

async function ask() {
  for (let n = 0; n < 3; n += 1) {
    try {
      const res = await fetch(address, { signal: AbortSignal.timeout(10_000) });
      if (res.ok) return await res.json();
    } catch {
      // the next try
    }
    await new Promise((done) => setTimeout(done, 5_000));
  }
  return null;
}

const { run, why } = mayStart(await ask(), Date.now(), minutes * 60_000);
console.log(run ? why : `::warning title=Skipped tonight::${why} Nothing was changed. The next run does the work.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
