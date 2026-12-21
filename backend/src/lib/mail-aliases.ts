import type { Context } from "hono";
import type { Env } from "../types";
import { activeCompanySql } from "../scm/lib/companyScope";

type Ctx = Context<{ Bindings: Env }>;

/** alias address -> the active mailbox address it belongs to, both lower case, for the active company. */
export type AliasTargets = Map<string, string>;

function tableMissing(e: unknown): boolean {
  const text = e instanceof Error ? e.message : String(e);
  return /email_address_aliases/.test(text) && /no such table|does not exist/i.test(text);
}

/** Every alias of an active mailbox of the active company. Empty where the alias table has not been created yet. */
export async function aliasTargets(c: Ctx): Promise<AliasTargets> {
  try {
    const res = await c.env.DB.prepare(
      `SELECT lower(al.alias) AS alias, lower(a.address) AS address
         FROM email_address_aliases al JOIN email_addresses a ON a.id = al.address_id
        WHERE a.active = 1${activeCompanySql(c, "a.company_id")}${activeCompanySql(c, "al.company_id")}`,
    ).all<{ alias: string; address: string }>();
    return new Map(res.results.map((r) => [r.alias, r.address]));
  } catch (e) {
    if (tableMissing(e)) return new Map();
    throw e;
  }
}

/** The mailbox a stored `mailbox_address` is shown and scoped under: the alias's mailbox, or the address itself. */
export function mailboxOf(aliasOf: AliasTargets, address: string | null): string {
  const lc = (address ?? "").toLowerCase();
  return aliasOf.get(lc) ?? (address ?? "");
}

/** The addresses a set of mailboxes can read: the mailboxes plus every alias that points at one of them. */
export function withAliases(aliasOf: AliasTargets, mailboxes: string[]): string[] {
  const own = new Set(mailboxes.map((a) => a.toLowerCase()));
  const out = [...own];
  for (const [alias, target] of aliasOf) if (own.has(target) && !own.has(alias)) out.push(alias);
  return out;
}

/** SQL fragment: thread alias `t` is addressed to an alias of an active mailbox of the active company. */
export function aliasedThreadSql(c: Ctx): string {
  return `EXISTS (SELECT 1 FROM email_address_aliases al JOIN email_addresses ab ON ab.id = al.address_id
     WHERE lower(al.alias) = lower(COALESCE(t.mailbox_address, '')) AND ab.active = 1${activeCompanySql(c, "ab.company_id")}${activeCompanySql(c, "al.company_id")})`;
}
