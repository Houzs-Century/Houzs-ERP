import { normalizePhone } from "../scm/shared/phone";

export type BoothCashierStillOn = { id: number; code: string; name: string; company: string; same: "phone" | "name" };
export type BoothCashierNotice = { booth_cashiers?: BoothCashierStillOn[]; booth_cashiers_unchecked?: true };

const nameKey = (v: string | null | undefined) => (v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

export async function boothCashierNotice(db: D1Database, userId: number, companyIds: number[]): Promise<BoothCashierNotice> {
  if (companyIds.length === 0) return {};
  try {
    const person = await db.prepare(`SELECT name, phone FROM users WHERE id = ?`).bind(userId).first<{ name: string | null; phone: string | null }>();
    if (!person) return {};
    const rows = await db
      .prepare(`SELECT p.id, p.code, p.name, p.phone, co.code AS company FROM pos_cashiers p JOIN companies co ON co.id = p.company_id WHERE p.active = TRUE AND p.company_id IN (${companyIds.map(() => "?").join(", ")}) ORDER BY p.code`)
      .bind(...companyIds)
      .all<{ id: number; code: string; name: string; phone: string | null; company: string }>();
    const phone = normalizePhone(person.phone);
    const name = nameKey(person.name);
    const found: BoothCashierStillOn[] = [];
    for (const r of rows.results ?? []) {
      const same = phone !== null && normalizePhone(r.phone) === phone ? "phone" : name !== "" && nameKey(r.name) === name ? "name" : null;
      if (same) found.push({ id: Number(r.id), code: r.code, name: r.name, company: r.company, same });
    }
    return found.length ? { booth_cashiers: found } : {};
  } catch (e) {
    console.error("[users] booth cashier check failed:", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return { booth_cashiers_unchecked: true };
  }
}
