import { test } from "node:test";
import assert from "node:assert/strict";
import { scanWorkflow, selfTest } from "./check-workflow-dump-artifacts.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("every built-in probe gives its expected verdict", () => {
  assert.deepEqual(selfTest(), []);
});

test("the 2026-11-09 staging refresh shape is refused", () => {
  const wf = [
    "jobs:",
    "  dump:",
    "    steps:",
    "      - run: gzip -1 prod-data.sql",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: prod-data",
    "          path: |",
    "            prod-data.sql.gz",
    "            prod-switches.txt",
    "          retention-days: 1",
  ].join("\n");
  const r = scanWorkflow(wf);
  assert.equal(r.uploads, 1);
  assert.equal(r.findings.length, 1);
  assert.match(r.findings[0].why, /prod-data\.sql\.gz/);
});

test("a sealed upload in the same job passes, one in another job does not", () => {
  const sealed = (sameJob) => [
    "jobs:",
    "  a:",
    "    steps:",
    "      - uses: ./.github/actions/seal-artifact",
    "        with:",
    "          mode: seal",
    "          paths: golive-backup/",
    ...(sameJob ? [] : ["  b:", "    steps:"]),
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: golive-hc-backup-1",
    "          path: sealed/",
  ].join("\n");
  assert.equal(scanWorkflow(sealed(true)).findings.length, 0);
  assert.equal(scanWorkflow(sealed(false)).findings.length, 1);
});

const backupWf = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows", "nightly-db-backup.yml"),
  "utf8",
);

test("the nightly backup passes, and fails the moment its encryption step is removed", () => {
  const ok = scanWorkflow(backupWf);
  assert.equal(ok.bucketUploads, 1);
  assert.deepEqual(ok.findings, []);
  const unsealed = backupWf.replace(/\n      - name: Encrypt the dump[\s\S]*?(?=\n      - name: Upload)/, "");
  assert.notEqual(unsealed, backupWf);
  const bad = scanWorkflow(unsealed);
  assert.equal(bad.findings.length, 1);
  assert.match(bad.findings[0].why, /no encryption step before it/);
});

function stepScript(marker, wf = backupWf) {
  const lines = wf.split("\n");
  const at = lines.findIndex((l) => marker.test(l));
  let r = lines.findIndex((l, i) => i > at && /^\s*run: \|\s*$/.test(l));
  const indent = lines[r].length - lines[r].trimStart().length;
  const body = [];
  for (r++; r < lines.length && (lines[r].trim() === "" || lines[r].length - lines[r].trimStart().length > indent); r++) body.push(lines[r]);
  return body.join("\n");
}
const configStepScript = () => stepScript(/^\s*id: cfg\s*$/);

function runStep(script, env) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "backup-step-"));
  const summary = path.join(dir, "summary");
  const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], {
    env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, ...env },
    encoding: "utf8",
  });
  return { status: r.status, errors: r.stdout.split("\n").filter((l) => l.startsWith("::error::")) };
}

function runConfigStep(env) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "backup-cfg-"));
  const out = path.join(dir, "out");
  fs.writeFileSync(out, "");
  const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", configStepScript()], {
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout, output: fs.readFileSync(out, "utf8") };
}

const ALL = {
  DATABASE_URL: "x", BACKUP_R2_ACCOUNT_ID: "x", BACKUP_R2_ACCESS_KEY_ID: "x",
  BACKUP_R2_SECRET_ACCESS_KEY: "x", BACKUP_R2_BUCKET: "x", BACKUP_PUBKEY: "x",
};

const onPosix = { skip: process.platform === "win32" };
const stepNamed = (name) => backupWf.split("\n      - ").find((s) => s.startsWith(`name: ${name}\n`)) ?? "";

test("never set up: the run says so, and the job that copies the database is skipped", onPosix, () => {
  const r = runConfigStep({ DATABASE_URL: "x" });
  assert.deepEqual([r.status, r.stdout.trim(), r.output.trim()], [0, "", "state=none"]);
  assert.match(stepNamed("Not set up, nothing stored"), /if: steps\.cfg\.outputs\.state == 'none'\n[\s\S]*GITHUB_STEP_SUMMARY/);
  assert.match(backupWf, /\n  backup:\n    needs: settings\n    if: needs\.settings\.outputs\.state == 'ready'\n/);
  assert.ok(backupWf.indexOf("pg_dump \"$DATABASE_URL\"") > backupWf.indexOf("\n  backup:\n"));
});

test("partly set up: a warning names what is missing", onPosix, () => {
  const { BACKUP_PUBKEY: _key, ...some } = ALL;
  const r = runConfigStep(some);
  assert.deepEqual([r.status, r.output.trim()], [0, "state=part"]);
  assert.equal(r.stdout.trim(), "::warning::the backup is only partly set up, nothing stored: BACKUP_PUBKEY missing");
  assert.equal(runConfigStep({ ...ALL, DATABASE_URL: "" }).output.trim(), "state=part");
  assert.match(stepNamed("Only partly set up, nothing stored"), /if: steps\.cfg\.outputs\.state == 'part'\n[\s\S]*GITHUB_STEP_SUMMARY/);
});

test("not set up or partly set up: the nightly run fails with one line, a run by hand only reports it", onPosix, () => {
  for (const name of ["Not set up, nothing stored", "Only partly set up, nothing stored"]) {
    const script = stepScript(new RegExp(`^\\s*- name: ${name}$`));
    const nightly = runStep(script, { EVENT: "schedule" });
    assert.equal(nightly.status, 1, name);
    assert.equal(nightly.errors.length, 1, name);
    assert.match(nightly.errors[0], /no copy of the database was stored/);
    assert.deepEqual(runStep(script, { EVENT: "workflow_dispatch" }), { status: 0, errors: [] }, name);
    assert.match(stepNamed(name), /EVENT: \$\{\{ github\.event_name \}\}/);
  }
});

test("the copy is read back from R2 and compared before the run can pass", () => {
  const upload = stepNamed("Upload the encrypted files to R2");
  assert.match(upload, /aws s3api head-object[\s\S]*"\$remote_size" != "\$local_size"[\s\S]*exit 1/);
  assert.match(upload, /test ! -e backup \|\|[^\n]*exit 1/);
});

const drillWf = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows", "restore-drill.yml"),
  "utf8",
);

test("the restore drill fails when it is not set up, on every trigger", onPosix, () => {
  const script = stepScript(/^\s*- name: Check the settings are there$/, drillWf);
  const unset = runStep(script, {});
  assert.equal(unset.status, 1);
  assert.equal(unset.errors.length, 1);
  assert.match(unset.errors[0], /not set up.*BACKUP_PRIVKEY missing/);
  const all = { R2_ACCOUNT: "x", AWS_ACCESS_KEY_ID: "x", AWS_SECRET_ACCESS_KEY: "x", R2_BUCKET: "x", BACKUP_PRIVKEY: "x" };
  assert.deepEqual(runStep(script, all), { status: 0, errors: [] });
});

test("the restore drill runs monthly, keeps the private key to itself, and compares row counts with the manifest", () => {
  assert.match(drillWf, /\n  schedule:\n    - cron: '0 21 1 \* \*'/);
  assert.ok(!backupWf.includes("secrets.BACKUP_PRIVKEY"));
  assert.ok(!drillWf.includes("upload-artifact"));
  assert.match(backupWf, /pg_export_snapshot\(\)[\s\S]*--snapshot="\$DUMP_SNAPSHOT"[\s\S]*\\o backup\/manifest\.tsv/);
  const drill = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "backup-restore-drill.sh"), "utf8");
  assert.match(drillWf, /bash scripts\/backup-restore-drill\.sh/);
  assert.match(drill, /manifest\.tsv/);
  assert.match(drill, /if \[ "\$bad" -gt 0 \]; then[\s\S]*exit 1/);
});

test("all secrets set: ready, nothing printed", onPosix, () => {
  const r = runConfigStep(ALL);
  assert.deepEqual([r.status, r.stdout.trim(), r.output.trim()], [0, "", "state=ready"]);
});

test("the steps System Health reads by name exist in the two workflows", () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const code = fs.readFileSync(path.join(root, "backend/src/services/githubChecks.ts"), "utf8");
  const named = (c) => new RegExp(`export const ${c} = "([^"]+)"`).exec(code)[1];
  for (const c of ["BACKUP_UPLOAD_STEP", "BACKUP_NOT_SET_UP_STEP", "BACKUP_PARTLY_SET_UP_STEP"]) assert.ok(backupWf.includes(`- name: ${named(c)}\n`), c);
  const mirror = fs.readFileSync(path.join(root, ".github/workflows/mirror-sentinel.yml"), "utf8");
  assert.ok(mirror.includes(`- name: ${named("AMENDMENTS_STEP")}\n        if: env.COMPARES_ORDER_CHANGES == 'true'\n`));
});
