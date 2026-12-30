import { restKeyClaims } from "../db/rest-key-claims";
import type { Env } from "../types";
import type { EgressPolicy } from "./fetch-guard";

/** The review Worker's own settings, on top of the app's: the one Supabase project the copy may use and the review account's sign-in address. */
export type ReviewBindings = Env & {
  REVIEW_PROJECT_REF?: string;
  STORE_REVIEW_COPY_EMAIL?: string;
  SESSION_SIGNING_KEY?: string;
};

/** The only settings the app is given. Anything else the Worker holds is dropped. */
export const KEPT = [
  "HYPERDRIVE",
  "SESSION_CACHE",
  "POD_BUCKET",
  "SO_ITEM_PHOTOS",
  "PUBLIC_ASSETS",
  "SLIPS",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SESSION_SIGNING_KEY",
  "TOTP_ENCRYPTION_KEY",
  "PUBLIC_APP_URL",
] as const satisfies ReadonlyArray<keyof ReviewBindings>;

/** Switches the copy sets itself, whatever the dashboard says. */
export const FIXED = {
  AUTOCOUNT_SYNC_DISABLED: "true",
  AUTOCOUNT_API_URL: "",
  AUTOCOUNT_API_KEY: "",
  ROUTE_CHANGE_SEND_ENABLED: "false",
  SESSION_FALLBACK_ENABLED: "false",
  HOUZS_OWNS_2990: "true",
  COSTING_DISPLAY_ENABLED: "true",
  DP_BOARD_SOURCE: "sql",
} as const;

export function reviewEnv(env: ReviewBindings): Env {
  const kept = Object.fromEntries(KEPT.map((name) => [name, env[name]]));
  return { ...kept, ...FIXED } as unknown as Env;
}

/** Why the settings cannot be served with; empty when they can. Names only, never values. */
export function settingsProblems(env: ReviewBindings): string[] {
  const problems: string[] = [...KEPT, "REVIEW_PROJECT_REF" as const, "STORE_REVIEW_COPY_EMAIL" as const]
    .filter((name) => !env[name])
    .map((name) => `${name} is not set`);
  if (problems.length) return problems;
  const ref = env.REVIEW_PROJECT_REF ?? "";
  if (!/^[a-z0-9]{20}$/.test(ref)) problems.push("REVIEW_PROJECT_REF is not a project ref");
  if (env.SUPABASE_URL !== `https://${ref}.supabase.co`) problems.push("SUPABASE_URL is not the review project");
  const claims = restKeyClaims(env.SUPABASE_SERVICE_ROLE_KEY);
  if (claims.ref !== null && claims.ref !== ref) problems.push("the service key belongs to another project");
  if ((claims.role !== null && claims.role !== "service_role") || env.SUPABASE_SERVICE_ROLE_KEY.startsWith("sb_publishable_")) {
    problems.push("the REST key is not a service key");
  }
  if (!env.PUBLIC_APP_URL?.startsWith("https://")) problems.push("PUBLIC_APP_URL is not an https address");
  return problems;
}

export function egressPolicy(env: ReviewBindings): EgressPolicy {
  return { restOrigin: new URL(env.SUPABASE_URL).origin, ownOrigin: new URL(env.PUBLIC_APP_URL ?? "").origin };
}
