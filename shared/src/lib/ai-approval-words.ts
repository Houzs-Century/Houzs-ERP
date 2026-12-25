import { manyLines, oneLine } from "./safe-text";
import { fmtDate, fmtDateTime } from "../vendor/shared/format";

const MODULES: Record<string, string> = {
  accounting: "Accounting",
  admin: "Administration",
  assr: "Service cases",
  communication: "Announcements",
  consignment: "Consignment",
  delivery: "Delivery",
  fleet: "Fleet",
  hr: "HR",
  inventory: "Inventory",
  other: "Other",
  payroll: "Payroll",
  pos: "POS",
  products: "Products",
  projects: "Projects",
  purchasing: "Purchasing",
  "sales-orders": "Sales orders",
  security: "Security",
  "service-cases": "Service cases",
  several: "Several modules",
};

const WORDS: Record<string, string> = {
  ac: "AutoCount", acc: "account", ack: "confirmation", addr: "address", amt: "amount", ap: "AP", assr: "service case", bps: "%", bp: "%", bs: "BS", cn: "credit note", cs: "customer service", ctn: "cartons", desc: "description",
  delta: "difference", dept: "department", disc: "discount", do: "DO", doc: "document", ds: "DS", dp: "delivery planning", em: "EM", emp: "employee", epf: "EPF", eis: "EIS", esb: "ESB", est: "estimated", eta: "ETA", etd: "ETD", foc: "free of charge",
  ft: "ft", gl: "GL", gp: "gross profit", gps: "GPS", grn: "GRN", hub: "hub", ic: "IC", id: "", ids: "", img: "image", je: "journal entry", kg: "kg", km: "km", kpi: "KPI", lat: "latitude", lng: "longitude",
  max: "maximum", min: "minimum", misc: "other", moq: "minimum order quantity", mrp: "MRP", myr: "RM", ncr: "NCR", no: "number", nos: "numbers", orig: "original", ot: "OT", pc: "purchase consignment",
  pcb: "PCB", pct: "%", perm: "permission", pic: "person in charge", pi: "purchase invoice", pin: "PIN", pms: "PMS", po: "PO", pos: "POS", pr: "purchase return", puspakom: "PUSPAKOM", pwp: "PWP", qc: "QC", qty: "quantity", ref: "reference",
  refs: "references", reg: "registration", rm: "(RM)", sku: "SKU", sla: "target time", so: "SO", socso: "SOCSO", sst: "SST", sqm: "sq m", tf: "trade finance", threepl: "3PL", tin: "TIN", tng: "TNG", uom: "unit", url: "link", whatsapp: "WhatsApp",
};

const FIELDS: Record<string, string> = {
  internalExpectedDd: "Processing date",
  processingDate: "Processing date",
  expected_at: "Expected date",
  is_active: "Active",
  active: "Active",
  itemcode: "Item code",
  price1_sen: "Price 1",
  from: "From",
  to: "To",
  as_draft: "Save as draft",
  post_now: "Post now",
  debtorName: "Customer",
  debtor_name: "Customer",
  debtorCode: "Customer code",
  debtor_code: "Customer code",
  agent: "Salesperson",
  soDate: "SO date",
  so_date: "SO date",
  depositSen: "Deposit",
  customerSoNo: "Ref No.",
  customer_so_no: "Ref No.",
  customerDeliverByDate: "Deliver before",
  amendedDeliveryDate: "Amended delivery date",
  deliveryState: "Delivery region",
  customerState: "State",
  itemCode: "Item code",
  itemGroup: "Group",
  unitPriceSen: "Unit price",
  discountSen: "Discount",
  unitCostSen: "Unit cost",
  localTotalSen: "Total",
  paidAt: "Paid on",
  merchantProvider: "Bank",
  salespersonId: "Salesperson",
  uom: "Unit",
  driver1Id: "Driver 1",
  driver2Id: "Driver 2",
  helper1Id: "Helper 1",
  helper2Id: "Helper 2",
  lorryId: "Lorry",
  address1: "Address 1",
  address2: "Address 2",
  address3: "Address 3",
  address4: "Address 4",
  tier2_delta: "Tier 2 price difference",
  tier3_delta: "Tier 3 price difference",
  bps: "Rate",
  pct: "Percent",
  body_html: "Body",
  l1_by_name: "First approval by",
  doc_status_at_request: "Status when the request was made",
  est_complete: "Expected to be finished",
  no_event_reason: "Why there is no event",
  no_fair: "Not for a fair",
  rate_bp: "Rate",
  rate_bps: "Rate",
  weight_bp: "Weight",
  start_min: "Shift start",
  end_min: "Shift end",
  delivery_start_min: "Delivery start",
  delivery_end_min: "Delivery end",
  start_hhmm: "Start time",
  end_hhmm: "End time",
  late_min: "Late",
  buffer_min: "Gap between meetings",
  max_hours: "Longest booking (hours)",
  advance_days: "Book ahead up to (days)",
  min_score_x100: "From score",
  max_score_x100: "To score",
  m3_milli: "Size (m³)",
  unit_m3_milli: "Size of one (m³)",
  capacity_m3: "Capacity (m³)",
  eta_offset_s: "Arrives after leaving",
  leg_duration_s: "Driving time",
  leg_distance_m: "Driving distance",
  radius_m: "Radius",
  accuracy_m: "Accuracy",
  cross_category_fee: "Extra fee when an order has more than one category",
  cross_cat_followup_fee: "Fee for a later delivery of another category",
  assr_case_id: "Service case",
  zero_cost_ack: "Zero cost confirmed",
  require_ack: "Readers must confirm",
  assigned_to_2: "Assigned to (second person)",
  default_assignee2_id: "Second default assignee",
  logo_r2_key: "Logo file",
  print_logo_r2_key: "Logo file for printing",
  photo_r2_key: "Photo",
  proof_r2_key: "Proof file",
  record_r2_key: "Record file",
  r2_key: "File",
  img_key: "Image",
  thumb_key: "Small picture",
  photo_keys: "Photos",
  attachment_key: "Attachment",
  scan_file_key: "Scanned file",
  sla_hours: "Target time (hours)",
  summary_fee_sen: "Statement fee total",
  qty_delta: "Change in quantity",
  max_manual_disc_pct: "Largest manual discount %",
  number_dept_id: "Department for the number",
  per_floor_item: "Price per floor and item",
  boost_min_gp_pct: "Boost from gross profit %",
  boost_min_sales: "Boost from sales",
  delivery_substatus: "Delivery status (Remark 4)",
  vessel_voyage: "Vessel and voyage",
  etd_port_klang: "ETD Port Klang",
  ds_nos: "Dead stock numbers",
  dry_run: "Only check, change nothing",
  tpl: "Template",
};

const CLOCK = /^(delivery_)?(start|end)_min$/;
const MINUTES = /^(late|buffer)_min$/;
const PERCENT_X100 = /(^|_)bps?$/;
const TIMES_100 = /_x100$/;
const CUBIC = /(^|_)m3_milli$/;
const SECONDS = /^(eta_offset|leg_duration)_s$/;
const METRES = /^(leg_distance|radius|accuracy)_m$/;

const HOUR_OF_DAY = /^open_(from|to)$/;
const WEEKDAY_LIST = /^(open_)?days$|^weekdays$/;
const A_SUNDAY = Date.UTC(2023, 0, 1);
const weekdayName = (d: number): string => new Date(A_SUNDAY + d * 86_400_000).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });

const weekdays = (v: unknown[]): string | null => {
  const days = v.map(Number);
  if (!days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null;
  return days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(weekdayName).join(", ");
};

const CODE_FIELD = /(^|_)(status|stage|type|method|kind|mode|category|priority|outcome|result|action|decision|level|role)$/;
const MONEY = /(^|_)(sen|centi)$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-([0-9a-f]{12})/gi;
const snake = (k: string): string => k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
const sentence = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
const shortIds = (t: string): string => t.replace(UUID, (_all, tail: string) => `ID ending ${tail.slice(-6)}`);
const identifier = (k: string): boolean => /^[a-z][A-Za-z0-9]*(_[A-Za-z0-9]+)*$/.test(k);

const oneWord = (w: string): string => {
  const numbered = /^([a-z]{3,})(\d)$/.exec(w);
  return numbered ? `${WORDS[numbered[1]] ?? numbered[1]} ${numbered[2]}` : (WORDS[w] ?? w);
};

/** A connector tool's name in words. */
export const toolText = (tool: string): string => sentence(tool.replace(/_/g, " "));

/** A module's name as the ERP menu says it. */
export const moduleText = (code: string): string => MODULES[code] ?? sentence(code.replace(/[-_]/g, " "));

/** One field name in words: `unit_price_sen` -> "Unit price". Anything that is not a field name is left as it is. */
export function fieldWords(key: string): string {
  if (!identifier(key)) return shortIds(oneLine(key));
  const k = snake(key);
  const named = FIELDS[key] ?? FIELDS[k];
  if (named) return named;
  const words = k.replace(MONEY, "").replace(/^is_(?=.)/, "").replace(/_by_name$/, "_by").split("_").map(oneWord).filter(Boolean);
  return sentence(words.join(" ")) || "Record";
}

const PATH = " > ";
const ROW = /^(Row \d+)(?: (\S*))?: ([\s\S]*)$/;

/** The path of a change in words: "Row 3 SO-1: lines > SOFA-1 > unitPriceSen" -> "Row 3, SO-1: Lines, SOFA-1, Unit price". */
export function fieldText(field: string): string {
  const m = ROW.exec(field);
  if (m) return `${m[1]}${m[2] ? `, ${shortIds(m[2])}` : ""}: ${fieldText(m[3])}`;
  return field.split(PATH).map(fieldWords).join(", ");
}

const money = (n: number): string => `RM ${(n / 100).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const two = (n: number): string => String(n).padStart(2, "0");
const many = (n: number, one: string): string => `${n.toLocaleString("en-MY")} ${one}${Math.abs(n) === 1 ? "" : "s"}`;

function wholeNumber(k: string, n: number): string | null {
  if (MONEY.test(k)) return money(n);
  if (HOUR_OF_DAY.test(k) && n >= 0 && n <= 24) return `${two(n)}:00`;
  if (CLOCK.test(k) && n >= 0 && n <= 2880) return `${two(Math.floor(n / 60) % 24)}:${two(n % 60)}${n >= 1440 ? " (next day)" : ""}`;
  if (MINUTES.test(k)) return many(n, "minute");
  if (PERCENT_X100.test(k)) return `${n / 100}%`;
  if (TIMES_100.test(k)) return String(n / 100);
  if (CUBIC.test(k)) return `${n / 1000} m³`;
  if (SECONDS.test(k)) return n % 60 === 0 ? many(n / 60, "minute") : many(n, "second");
  return METRES.test(k) ? `${n.toLocaleString("en-MY")} m` : null;
}

const inBlock = (t: string): string => (/[;,\r\n]|: /.test(t) ? JSON.stringify(t) : t);

function plainValue(key: string, given: unknown, indent: string, inside = false): string {
  const v = inside && typeof given === "string" ? inBlock(given) : given;
  if (v === null || v === undefined || v === "") return "(empty)";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) {
    if (v.length === 0) return "(none)";
    const named = WEEKDAY_LIST.test(snake(key)) ? weekdays(v) : null;
    if (named) return named;
    return v.map((x, i) => (x && typeof x === "object" ? `\n${indent}${i + 1}. ${plainValue(key, x, `${indent}   `, true)}` : plainValue(key, x, indent, true))).join(v.some((x) => x && typeof x === "object") ? "" : ", ");
  }
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${identifier(k) ? fieldWords(k) : inBlock(fieldWords(k))}: ${plainValue(k, x, `${indent}   `, true)}`).join("; ") || "(empty)";
  const t = String(v);
  const k = snake(key);
  if (/^-?\d+$/.test(t)) {
    const counted = wholeNumber(k, Number(t));
    if (counted) return counted;
  }
  if (/^(true|false)$/.test(t)) return t === "true" ? "Yes" : "No";
  if (/^\d{4}-\d\d-\d\d$/.test(t)) return fmtDate(t);
  if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(t)) return fmtDateTime(t);
  if (CODE_FIELD.test(k) && /^([A-Z]+(_[A-Z]+)*|[a-z]+(_[a-z]+)+)$/.test(t)) return sentence(t.replace(/_/g, " ").toLowerCase());
  return shortIds(oneLine(t));
}

/** A stored value as a person reads it: RM for sen, Yes / No, a date, a list line by line. Never drops a part of it. */
export function valueText(field: string, shown: string): string {
  const key = field.split(PATH).at(-1)?.replace(/^Row \d+ ?\S*: /, "") ?? field;
  if (/^[[{]/.test(shown)) {
    try {
      return plainValue(key, JSON.parse(shown), "").trim();
    } catch {
      return oneLine(shown);
    }
  }
  return plainValue(key, shown, "");
}

const THINGS: Record<string, string> = { assr: "service case", "mfg-sales-orders": "sales order", "mfg-purchase-orders": "purchase order", "delivery-orders-mfg": "delivery order", grns: "goods receipt", hr: "HR record" };
const singular = (t: string): string => t.replace(/ies$/, "y").replace(/([^s])s$/, "$1");

function addressText(verb: string, address: string): string {
  const parts = address.split("?")[0].split("/").filter((p) => p && !/^(api|scm)$/.test(p));
  const name = parts[0] ?? "record";
  const isWord = (p: string): boolean => /^[a-z]+(-[a-z]+)*$/.test(p);
  const rest = parts.slice(1);
  const record = [THINGS[name] ?? singular(name.replace(/-/g, " ")), ...rest.filter((p) => !isWord(p)).map(shortIds)].join(" ");
  const about = rest.filter(isWord).map((p) => p.replace(/-/g, " ")).join(" ");
  if (!verb) return about ? `${record} ${about}` : record;
  if (verb === "POST") return about ? `${sentence(about)}: ${record}` : `Create ${record}`;
  const does = verb === "DELETE" ? "Delete" : "Update";
  return about ? `${does} ${about} of ${record}` : `${does} ${record}`;
}

/** A sentence from the server with every address and record id in it put in words. */
export function plainText(text: string): string {
  return shortIds(manyLines(text).replace(/\b(POST|PUT|PATCH|DELETE) (\/api\/[^\s,;()]+)/g, (_all, verb: string, a: string) => addressText(verb, a)).replace(/\/api\/[^\s,;()]+/g, (a) => addressText("", a))).replace(/ \(HTTP \d{3}\)/g, "");
}

const RESULTS: Record<string, string> = {
  "daily limit": "You had reached the daily limit of AI changes. Try again tomorrow.",
  "connection revoked": "The AI app that proposed it was disconnected. Connect it again and ask it to prepare the change again.",
  "no connector access": "Your AI Connector access was off. Ask your administrator to turn it on.",
  "no permission": "Your role does not allow this change. Ask your administrator if you need it.",
  "stale record": "The record had changed since this was prepared. Ask the AI to prepare it again.",
  "switched off": "AI changes were switched off for this module. Ask your administrator, then ask the AI again.",
  "would drop rows": "It would have removed lines from the record. Make this change in the ERP.",
};

/** The stored outcome of a change in one plain sentence; "" when the state badge already says it. */
export function resultText(note: string, ok: boolean): string {
  const http = /^(HTTP|re-read) (\d{3})$/.exec(note);
  if (!http) return RESULTS[note] ?? plainText(note);
  if (ok) return "";
  const n = Number(http[2]);
  if (n === 401 || n === 403) return RESULTS["no permission"];
  if (n === 404) return "The record was not found. Check it in the ERP.";
  if (n === 409 || n === 428) return "The record had changed or is locked. Ask the AI to read it again and prepare it again.";
  if (n === 501) return "This is not set up in the ERP, so nothing was changed. Tell your administrator.";
  if (n >= 500 && http[1] === "re-read") return "The record could not be read, so nothing was sent or changed. Ask the AI to prepare it again.";
  return n >= 500 ? "The ERP had an error, so it is not known whether this was saved. Check the record before sending it again." : "The ERP did not accept the values. Ask the AI to check them and prepare it again.";
}

/** The state badge where "Done" or "The ERP refused it" would say more than is known; null when the plain state is right. */
export function outcomeBadge(state: string, result: string): "Partly done" | "Not known, check it" | "Approved, but not done" | null {
  if (state !== "done" && state !== "failed") return null;
  const rows = /^(\d+) of (\d+) (?:rows|steps) changed(.*)$/.exec(result);
  if (state === "done") return result.startsWith("Partly done") || (rows && (rows[1] !== rows[2] || rows[3])) ? "Partly done" : null;
  if (/^HTTP 5(?!01)\d\d$/.test(result) || result.startsWith("It is not known") || rows?.[3].includes("not known")) return "Not known, check it";
  return /^(?:re-read \d{3}|HTTP 501)$/.test(result) || result.startsWith("Not done") || rows ? "Approved, but not done" : null;
}

/** The notes of a change without the lines its badges already show. */
export const noteLines = (lines: readonly string[], company: string): string[] => lines.filter((l) => !l.startsWith("Module: ") && l !== `Company: ${company}`).map(plainText);
