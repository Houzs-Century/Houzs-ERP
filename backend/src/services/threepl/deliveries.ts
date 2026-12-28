import { lorryDoSql } from "../../scm/lib/delivery-type";
import { DO_ARRIVED_STATES } from "../../scm/shared/do-shipped-states";
import { buildVariantSummary } from "../../scm/shared/variant-summary";
import { normCategory, summariseReadiness, type ReadinessLine } from "../../scm/lib/so-readiness";
import { derivePlanningState, type DeliveryState } from "../../scm/routes/delivery-planning";
import { soExemptionExpiryOf } from "../../scm/lib/so-exemption-expiry";
import { todayMyt } from "../../scm/lib/my-time";
import { bool, str, strOrNull, type Db, type Row } from "./db";
import type { ThreeplUser } from "./session";


export interface DeliveryItem {
  code: string;
  description: string;
  description2: string | null;
  qty: number;
  uom: string | null;
  category: string | null;
  variant: string | null;
  stock: "READY" | "PARTIAL" | "PENDING";
  poEta: string | null;
  incoming: Array<{ po: string; eta: string | null }>;
}

export interface DeliveryJob {
  key: string;
  soDocNo: string | null;
  doNo: string;
  customer: string;
  address: string;
  phone: string | null;
  customerDate: string | null;
  plannedDate: string | null;
  split: boolean;
  exemptionDate: string | null;
  balanceSen: number | null;
  status: string;
  dpState: DeliveryState;
  doDate: string | null;
  lorry: string | null;
  driver: string | null;
  helpers: string[];
  departedAt: string | null;
  arrivedAt: string | null;
  deliveredAt: string | null;
  proof: boolean;
  done: boolean;
  items: DeliveryItem[];
}

const PLATE = (col: string) => `regexp_replace(upper(coalesce(${col}, '')), '[^A-Z0-9]', '', 'g')`;

const FLEET = `
  WITH ly AS (SELECT id, ${PLATE("plate")} AS np FROM scm.lorries WHERE threepl_company_id = $1::uuid AND company_id = $2),
       dr AS (SELECT id FROM scm.drivers WHERE threepl_company_id = $1::uuid AND company_id = $2),
       hp AS (SELECT id FROM scm.helpers WHERE threepl_company_id = $1::uuid AND company_id = $2)`;

const ON_FLEET_CREW = `(c.lorry_id IN (SELECT id FROM ly)
    OR (${PLATE("c.lorry_plate")} <> '' AND ${PLATE("c.lorry_plate")} IN (SELECT np FROM ly WHERE np <> ''))
    OR c.driver_1_id IN (SELECT id FROM dr) OR c.driver_2_id IN (SELECT id FROM dr)
    OR c.helper_1_id IN (SELECT id FROM hp) OR c.helper_2_id IN (SELECT id FROM hp))`;

const ON_FLEET_TRIP = `EXISTS (SELECT 1 FROM scm.trip_stops ts JOIN scm.trips t ON t.id = ts.trip_id
     WHERE ts.do_id = d.id AND t.company_id = $2 AND upper(coalesce(t.status::text, '')) <> 'CANCELLED'
       AND (t.lorry_id IN (SELECT id FROM ly) OR t.driver_id IN (SELECT id FROM dr)
            OR t.helper_1_id IN (SELECT id FROM hp) OR t.helper_2_id IN (SELECT id FROM hp)))`;

/** The 3PL's own Delivery Orders: on its lorries, drivers or helpers by the DO crew or by the lorry run. */
export const DO_JOBS = `${FLEET}
  SELECT d.id::text AS key, d.so_doc_no, d.do_number, d.debtor_name,
         d.address1, d.address2, d.city, d.state, d.postcode, d.phone,
         s.customer_delivery_date::text AS customer_date, COALESCE(d.amended_delivery_date, s.amended_delivery_date)::text AS planned_date,
         (d.amended_delivery_date IS NOT NULL OR EXISTS (SELECT 1 FROM scm.delivery_orders o WHERE o.so_doc_no = d.so_doc_no AND o.company_id = d.company_id AND o.id <> d.id AND upper(o.status::text) <> 'CANCELLED' AND ${lorryDoSql("o")})
          OR EXISTS (SELECT 1 FROM scm.mfg_sales_order_items i WHERE i.doc_no = d.so_doc_no AND i.company_id = d.company_id AND i.cancelled = false
                      AND i.qty > coalesce((SELECT sum(l.qty) FROM scm.delivery_order_items l JOIN scm.delivery_orders p ON p.id = l.delivery_order_id
                                             WHERE l.so_item_id = i.id AND upper(p.status::text) <> 'CANCELLED'), 0))) AS split,
         s.sales_exemption_expiry::text AS sales_exemption_expiry, ac.expiry_date::text AS ac_expiry,
         COALESCE(pt.balance_sen_live, s.balance_sen) AS balance_sen, d.status::text AS status,
         s.delivery_state AS stored_state, s.status::text AS so_status, d.do_date::text AS do_date,
         COALESCE(d.amended_delivery_date, s.amended_delivery_date, s.customer_delivery_date)::text AS effective_date,
         COALESCE(c.lorry_plate, d.vehicle) AS lorry, COALESCE(c.driver_1_name, d.driver_name) AS driver,
         c.helper_1_name AS helper_1, c.helper_2_name AS helper_2,
         to_char(d.departure_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS departed_at,
         to_char(d.arrival_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS arrived_at,
         to_char(COALESCE(d.delivered_at, d.signed_at) AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM-DD HH24:MI') AS delivered_at,
         (d.pod_r2_key IS NOT NULL OR d.signature_data IS NOT NULL OR jsonb_array_length(COALESCE(d.pod_photo_keys, '[]'::jsonb)) > 0) AS proof
    FROM scm.delivery_orders d
    LEFT JOIN scm.delivery_order_crew c ON c.do_id = d.id
    LEFT JOIN scm.mfg_sales_orders s ON s.doc_no = d.so_doc_no AND s.company_id = d.company_id
    LEFT JOIN scm.mfg_sales_orders_with_payment_totals pt ON pt.doc_no = s.doc_no AND pt.company_id = s.company_id
    LEFT JOIN public.sales_orders ac ON ac.doc_no = NULLIF(trim(s.linked_ac_docno), '') AND ac.company_id = s.company_id
   WHERE d.company_id = $2 AND upper(d.status::text) <> 'CANCELLED' AND ${lorryDoSql("d")}
     AND ((c.id IS NOT NULL AND ${ON_FLEET_CREW}) OR ${ON_FLEET_TRIP})`;

const INCOMING = `(SELECT json_agg(json_build_object('po', t.po_number, 'eta', t.eta) ORDER BY t.po_number)::text FROM (
    SELECT po.po_number,
           min(CASE WHEN coalesce(pi.qty, 0) - coalesce(pi.received_qty, 0) > 0 AND upper(coalesce(po.status::text, '')) <> 'RECEIVED'
                    THEN COALESCE(GREATEST(pi.delivery_date::date, pi.supplier_delivery_date_2, pi.supplier_delivery_date_3, pi.supplier_delivery_date_4),
                                  GREATEST(po.expected_at::date, po.supplier_delivery_date_2, po.supplier_delivery_date_3, po.supplier_delivery_date_4))
               END)::text AS eta
      FROM scm.purchase_order_items pi JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
     WHERE pi.so_item_id = di.so_item_id AND pi.company_id = $2 AND po.po_number IS NOT NULL
       AND upper(coalesce(po.status::text, '')) <> 'CANCELLED'
     GROUP BY po.po_number) t)`;

export const DO_ITEMS = `
  SELECT di.delivery_order_id::text AS owner, di.item_code, di.description, di.description2, di.qty, di.uom, di.item_group,
         di.variants::text AS variants, si.stock_status, ${INCOMING} AS incoming
    FROM scm.delivery_order_items di
    LEFT JOIN scm.mfg_sales_order_items si ON si.id = di.so_item_id AND si.company_id = di.company_id
   WHERE di.company_id = $2 AND di.delivery_order_id IN (SELECT jsonb_array_elements_text($1::text::jsonb)::uuid)
   ORDER BY di.line_no NULLS LAST, di.id`;

export const SO_LINES = `
  SELECT i.doc_no, i.item_group, i.item_code, i.stock_status, i.cancelled,
         (SELECT p.category FROM scm.mfg_products p WHERE p.code = i.item_code AND p.company_id = i.company_id
           ORDER BY p.category NULLS LAST LIMIT 1) AS category
    FROM scm.mfg_sales_order_items i
   WHERE i.company_id = $2 AND i.doc_no IN (SELECT jsonb_array_elements_text($1::text::jsonb))
   ORDER BY i.doc_no, i.line_no NULLS LAST, i.id`;

export function parseIncoming(v: unknown): DeliveryItem["incoming"] {
  try {
    const arr: unknown = v ? JSON.parse(str(v)) : [];
    if (!Array.isArray(arr)) return [];
    return (arr as unknown[])
      .filter((x): x is { po: unknown; eta?: unknown } => typeof x === "object" && x !== null && !!(x as { po?: unknown }).po)
      .map((x) => ({ po: str(x.po), eta: strOrNull(x.eta) }));
  } catch {
    return [];
  }
}

export const stockOf = (v: unknown): DeliveryItem["stock"] => {
  const t = str(v).toUpperCase();
  return t === "READY" ? "READY" : t === "PARTIAL" ? "PARTIAL" : "PENDING";
};

const joinAddress = (r: Row): string =>
  [r.address1, r.address2, [r.postcode, r.city].filter((v) => v).join(" "), r.state]
    .map((v) => str(v).trim()).filter((v) => v).join(", ");

export function toJob(r: Row): DeliveryJob {
  const status = str(r.status).toUpperCase();
  return {
    key: str(r.key),
    soDocNo: strOrNull(r.so_doc_no),
    doNo: str(r.do_number),
    customer: str(r.debtor_name),
    address: joinAddress(r),
    phone: strOrNull(r.phone),
    customerDate: strOrNull(r.customer_date),
    plannedDate: strOrNull(r.planned_date),
    split: bool(r.split),
    exemptionDate: soExemptionExpiryOf({
      customer_delivery_date: strOrNull(r.customer_date),
      sales_exemption_expiry: strOrNull(r.sales_exemption_expiry),
      ac_sales_exemption_expiry: strOrNull(r.ac_expiry),
    }),
    balanceSen: r.balance_sen == null ? null : Number(r.balance_sen),
    status,
    dpState: "PENDING_DELIVERY",
    doDate: strOrNull(r.do_date),
    lorry: strOrNull(r.lorry),
    driver: strOrNull(r.driver),
    helpers: [r.helper_1, r.helper_2].map((h) => str(h)).filter((h) => h),
    departedAt: strOrNull(r.departed_at),
    arrivedAt: strOrNull(r.arrived_at),
    deliveredAt: strOrNull(r.delivered_at),
    proof: bool(r.proof),
    done: (DO_ARRIVED_STATES as readonly string[]).includes(status),
    items: [],
  };
}

async function attachDpStates(db: Db, companyId: number, jobs: DeliveryJob[], raw: Row[]): Promise<void> {
  const docNos = [...new Set(jobs.map((j) => j.soDocNo).filter((d): d is string => !!d))];
  const lines = docNos.length ? await db.query(SO_LINES, [JSON.stringify(docNos), companyId]) : [];
  const byDoc = new Map<string, ReadinessLine[]>();
  for (const l of lines) {
    const arr = byDoc.get(str(l.doc_no)) ?? [];
    arr.push({
      item_group: strOrNull(l.item_group), item_code: strOrNull(l.item_code),
      category: l.category ? normCategory(str(l.category)) : null,
      stock_status: str(l.stock_status) || "PENDING", cancelled: bool(l.cancelled),
    });
    byDoc.set(str(l.doc_no), arr);
  }
  const today = todayMyt();
  jobs.forEach((j, n) => {
    const r = raw[n]!;
    j.dpState = derivePlanningState({
      storedOverride: strOrNull(r.stored_state),
      status: j.done ? "DELIVERED" : strOrNull(r.so_status),
      readiness: { isShipReady: summariseReadiness(byDoc.get(j.soDocNo ?? "") ?? []).isShipReady },
      delivered: 0,
      remaining: 1,
      effectiveDD: strOrNull(r.effective_date),
      amendedDD: j.plannedDate,
      salesExemptionExpiry: j.exemptionDate,
      today,
    });
  });
}

export function toItem(r: Row): DeliveryItem {
  let variants: Record<string, unknown> | null = null;
  try { variants = r.variants ? (JSON.parse(str(r.variants)) as Record<string, unknown>) : null; } catch { variants = null; }
  const variant = variants && typeof variants === "object" ? buildVariantSummary(strOrNull(r.item_group), variants) : "";
  const incoming = parseIncoming(r.incoming);
  const etas = incoming.map((x) => x.eta).filter((d): d is string => !!d).sort();
  return {
    code: str(r.item_code), description: str(r.description), description2: strOrNull(r.description2), qty: Number(r.qty ?? 0),
    uom: strOrNull(r.uom), category: strOrNull(r.item_group), variant: variant || null,
    stock: stockOf(r.stock_status), poEta: etas[0] ?? null, incoming,
  };
}

/** Every Delivery Order on the 3PL's own fleet, in its own company, earliest date first. */
export async function listDeliveries(db: Db, who: Pick<ThreeplUser, "threeplId" | "companyId">): Promise<DeliveryJob[]> {
  const raw = await db.query(DO_JOBS, [who.threeplId, who.companyId]);
  const jobs = raw.map(toJob);
  await attachDpStates(db, who.companyId, jobs, raw);
  const ids = jobs.map((j) => j.key);
  const items = ids.length ? await db.query(DO_ITEMS, [JSON.stringify(ids), who.companyId]) : [];
  const byOwner = new Map<string, DeliveryItem[]>();
  for (const r of items) {
    const list = byOwner.get(str(r.owner)) ?? [];
    list.push(toItem(r));
    byOwner.set(str(r.owner), list);
  }
  for (const j of jobs) j.items = byOwner.get(j.key) ?? [];
  const day = (j: DeliveryJob) => j.plannedDate ?? j.customerDate ?? "9999-12-31";
  jobs.sort((a, b) => day(a).localeCompare(day(b)) || a.doNo.localeCompare(b.doNo));
  return jobs;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isRealDate = (v: string): boolean => {
  if (!DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
