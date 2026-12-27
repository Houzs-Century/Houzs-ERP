import { navLinks } from "../vendor/scm/lib/nav-links";

/** A phone number as WhatsApp wants it: digits with the country code (Malaysia when it starts with 0). */
export function whatsappNumber(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8) return null;
  return digits.startsWith("0") ? `6${digits}` : digits;
}

const press = { flex: "1 1 0", minWidth: 0, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center" as const, textDecoration: "none" };

/** The first thing on a Sales Order: when it comes, what is still owed, and what to do about either. */
export function SoTopCard({ delivery, late, total, paid, balance, phone, onAddPayment }: {
  delivery: string;
  late: boolean;
  total: string;
  paid: string;
  balance: string;
  phone: string | null | undefined;
  onAddPayment: (() => void) | null;
}) {
  const number = (phone ?? "").replace(/[^+\d]/g, "");
  const wa = phone ? whatsappNumber(phone) : null;
  return (
    <div className="card" data-so-top="">
      <div className="card-b" style={{ padding: "12px 13px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div className="fld-l">Delivery date</div>
            <div className="money" style={{ fontSize: 17, fontWeight: 800, color: late ? "var(--hz-c-err)" : "var(--ink)" }}>{delivery || "No date yet"}</div>
          </div>
          <div style={{ textAlign: "right", minWidth: 0 }}>
            <div className="fld-l">Balance</div>
            <div className="money" style={{ fontSize: 17, fontWeight: 800, color: "var(--hz-dk-err, #b23a3a)" }}>{balance}</div>
          </div>
        </div>
        <div className="money" style={{ fontSize: 11.5, color: "var(--mut)", marginTop: 4 }}>Total {total} · Paid {paid}</div>
        {(onAddPayment || number) && (
          <div style={{ display: "flex", gap: 8, marginTop: 11 }}>
            {onAddPayment && <button type="button" className="btn" style={{ ...press, height: 48, padding: 0 }} onClick={onAddPayment}>Add payment</button>}
            {number && <a className="btn-ghost" style={press} href={`tel:${number}`}>Call</a>}
            {wa && <a className="btn-ghost" style={press} href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">WhatsApp</a>}
          </div>
        )}
      </div>
    </div>
  );
}

/** The address opens Google Maps on the phone. */
export function SoMapLink({ address, postcode }: { address: string | null; postcode: string | null | undefined }) {
  const links = navLinks(address, postcode ?? null);
  if (!links) return null;
  return (
    <a className="btn-ghost" style={{ ...press, marginTop: 4 }} href={links.google} target="_blank" rel="noreferrer">Open in Maps</a>
  );
}
