// Runs the ERP on this machine over a built review copy: PostgREST, a small
// /rest/v1 front for it, and `wrangler dev` of the app itself, with the switches
// the review Worker fixes and its stand-ins for outside services (local-entry.ts).
// Every address in its settings is local and no key is given.
// No shebang: a test imports it.
//
// Needs `postgrest` on the path (or POSTGREST_BIN), or POSTGREST_IMAGE to run it
// with docker.
import { spawn, execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { FIXED_SWITCHES } from "./switches.mjs";
import { PICTURES, writePicture } from "./pictures.mjs";

const BACKEND = fileURLToPath(new URL("../../", import.meta.url));
const WRANGLER = path.join(BACKEND, "node_modules/wrangler/bin/wrangler.js");
const BUCKET = "houzs-erp-review";

/** The bare names the app imports, resolved as tsconfig.json says, from any directory. */
const aliases = () => Object.fromEntries(
  Object.entries(JSON.parse(readFileSync(path.join(BACKEND, "tsconfig.json"), "utf8")).compilerOptions.paths)
    .map(([name, [to]]) => [name, path.resolve(BACKEND, to)]));

const freePort = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.once("error", reject);
  s.listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function serviceKey(secret) {
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "service_role" })}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

async function until(what, probe, child, logs, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child.exitCode !== null) break;
    try {
      if (await probe()) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not come up: ${logs.join("").slice(-2000)}`);
}

function launch(command, args, options, logs) {
  const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));
  child.on("error", (e) => logs.push(String(e)));
  return child;
}

/** The whole group: wrangler and docker start their own children. */
function stopChild(child) {
  if (!child || child.exitCode !== null || !child.pid) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, 10_000);
    child.once("exit", () => { clearTimeout(force); resolve(); });
    try { process.kill(-child.pid, "SIGTERM"); } catch { clearTimeout(force); resolve(); }
  });
}

/**
 * @param restDatabaseUrl an administrator's address of the built copy, for PostgREST
 * @param appDatabaseUrl  the copy as review_app, as Hyperdrive signs in
 * @returns {{url: string, logs: string[], stop: () => Promise<void>}}
 */
export async function startApp({ restDatabaseUrl, appDatabaseUrl, onLog = null }) {
  const dir = mkdtempSync(path.join(tmpdir(), "review-app-"));
  const logs = [];
  if (onLog) logs.push = (line) => { onLog(line); return Array.prototype.push.call(logs, line); };
  const children = [];
  let front;
  const stop = async () => {
    await Promise.all(children.map(stopChild));
    if (front) await new Promise((r) => { front.closeAllConnections(); front.close(r); });
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const [restPort, frontPort, appPort, inspectorPort] = [await freePort(), await freePort(), await freePort(), await freePort()];
    const secret = randomBytes(48).toString("base64url");
    const restEnv = {
      PGRST_DB_URI: restDatabaseUrl,
      PGRST_DB_SCHEMAS: "public,scm",
      PGRST_DB_EXTRA_SEARCH_PATH: "public,extensions",
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: secret,
      PGRST_SERVER_HOST: "127.0.0.1",
      PGRST_SERVER_PORT: String(restPort),
      PGRST_DB_MAX_ROWS: "1000",
    };
    const image = process.env.POSTGREST_IMAGE;
    const rest = image
      ? launch("docker", ["run", "--rm", "--network", "host", ...Object.keys(restEnv).flatMap((k) => ["-e", k]), image], { env: { ...process.env, ...restEnv } }, logs)
      : launch(process.env.POSTGREST_BIN || "postgrest", [], { env: { ...process.env, ...restEnv }, cwd: dir }, logs);
    children.push(rest);
    await until("PostgREST", async () => (await fetch(`http://127.0.0.1:${restPort}/`)).ok, rest, logs);

    front = http.createServer((req, res) => {
      const upstream = http.request(
        { host: "127.0.0.1", port: restPort, method: req.method, path: req.url.replace(/^\/rest\/v1/, "") || "/", headers: { ...req.headers, host: `127.0.0.1:${restPort}` } },
        (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); },
      );
      upstream.on("error", () => { res.writeHead(502); res.end(); });
      req.pipe(upstream);
    });
    await new Promise((r) => front.listen(frontPort, "127.0.0.1", r));

    const config = path.join(dir, "wrangler.json");
    const state = path.join(dir, "state");
    writeFileSync(config, JSON.stringify({
      name: "review-copy-local",
      main: path.join(BACKEND, "scripts/review-copy/local-entry.ts"),
      compatibility_date: "2024-12-01",
      compatibility_flags: ["nodejs_compat"],
      alias: aliases(),
      vars: {
        ...FIXED_SWITCHES,
        SUPABASE_URL: `http://127.0.0.1:${frontPort}`,
        SUPABASE_SERVICE_ROLE_KEY: serviceKey(secret),
        SESSION_SIGNING_KEY: randomBytes(32).toString("base64"),
        TOTP_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
        PUBLIC_APP_URL: `http://127.0.0.1:${appPort}`,
      },
      hyperdrive: [{ binding: "HYPERDRIVE", id: "local", localConnectionString: appDatabaseUrl }],
      kv_namespaces: [{ binding: "SESSION_CACHE", id: "local" }],
      r2_buckets: ["POD_BUCKET", "SO_ITEM_PHOTOS", "PUBLIC_ASSETS", "SLIPS"].map((binding) => ({ binding, bucket_name: BUCKET })),
    }), { mode: 0o600 });

    const wranglerEnv = { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", WRANGLER_LOG_PATH: path.join(dir, "logs") };
    for (const picture of PICTURES) {
      const file = writePicture(dir, picture);
      await promisify(execFile)(process.execPath, [WRANGLER, "r2", "object", "put", `${BUCKET}/${picture.key}`, "--file", file,
        "--content-type", "image/png", "--local", "--persist-to", state, "--config", config], { env: wranglerEnv, cwd: dir });
    }
    const app = launch(process.execPath, [WRANGLER, "dev", "--config", config, "--local", "--ip", "127.0.0.1", "--port", String(appPort),
      "--inspector-port", String(inspectorPort), "--persist-to", state, "--show-interactive-dev-session=false"], { env: wranglerEnv, cwd: dir }, logs);
    children.push(app);
    const url = `http://127.0.0.1:${appPort}`;
    await until("the app", async () => (await fetch(`${url}/api/auth/me`)).status === 401, app, logs);
    return { url, logs, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}
