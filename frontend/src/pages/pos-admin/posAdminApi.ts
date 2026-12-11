import { api } from "../../api/client";
import { useQuery, type QueryState } from "../../hooks/useQuery";
import { normalizePosSettings, type PosSettings, type PosSettingsGroup } from "../../vendor/shared/pos-settings";
import type { ReportTotals } from "../../vendor/shared/pos-report";
import type { PosReceiptStatus } from "../../vendor/shared/pos-vocabulary";

export const POS_ADMIN = "/api/pos-admin";

export type PosBarcodeKind = "FACTORY" | "GENERATED" | "EXTRA";

export type PosItem = {
  id: number;
  product_id: string;
  item_code: string;
  name: string;
  category: string | null;
  uom: string;
  price_sen: number;
  cost_sen: number | null;
  preset_discount_type: "PCT" | "RM" | null;
  preset_discount_value: number | null;
  foc_allowed: boolean;
  max_manual_disc_pct: number | null;
  stock_source_warehouse_id: string | null;
  receipt_name: string | null;
  active: boolean;
  barcodes: { barcode: string; kind: PosBarcodeKind; id: number | null }[];
  stock_qty: number;
  sku_price_sen: number | null;
  event_prices: { project_id: number; price_sen: number }[];
  updated_at: string;
};

export type SkuCandidate = {
  product_id: string;
  code: string;
  name: string;
  category: string | null;
  barcode: string | null;
  sell_price_sen: number | null;
  cost_price_sen: number | null;
  stock_qty: number;
  pos_item_id: number | null;
  pos_active: boolean | null;
};

export type LabelRow = {
  product_id: string;
  code: string;
  name: string;
  category: string | null;
  factory_barcode: string | null;
  own_barcode: string | null;
  status: "FACTORY" | "GENERATED" | "NONE";
  sell_price_sen: number | null;
  is_pos_item: boolean;
};

export type PosCashier = {
  id: number;
  code: string;
  name: string;
  phone: string | null;
  role: "PARTTIME" | "SUPERVISOR";
  max_discount_pct: number;
  working_hours_note: string | null;
  bank_note: string | null;
  active: boolean;
  last_login_at: string | null;
  events: { project_id: number; name: string }[];
  created_at: string;
};

export type PosEventLink = {
  id: number;
  catalog_scope: "ALL" | "PICK";
  stock_source_warehouse_id: string | null;
  sst_default: boolean;
  receipt_header: string | null;
  catalog_version: number;
  pushed_at: string | null;
  cashiers: { id: number; name: string; code: string }[];
  item_ids: number[];
  price_overrides: { pos_item_id: number; price_sen: number }[];
};

export type PosEvent = {
  project_id: number;
  code: string | null;
  name: string;
  start_date: string | null;
  end_date: string | null;
  venue: string | null;
  event_type_slug: string | null;
  event_type_name: string | null;
  type_label: string;
  status: "COMING" | "ON GOING" | "DONE";
  linked: boolean;
  link: PosEventLink | null;
  terminals: { id: number; code: string; device_name: string | null; prepared_at: string | null; last_sync_at: string | null; active: boolean }[];
};

export type PosTerminal = {
  id: number;
  code: string;
  device_name: string | null;
  platform: string | null;
  project_id: number | null;
  project_name: string | null;
  printer: string | null;
  prepared_at: string | null;
  last_seen_at: string | null;
  last_sync_at: string | null;
  pending_count: number;
  pending_amount_sen: number;
  receipt_counter: number;
  app_version: string | null;
  status: string;
  active: boolean;
  reconnect: { device_name: string | null; requested_at: string } | null;
};

const list = <T,>(raw: unknown): T[] => (raw && typeof raw === "object" && Array.isArray((raw as { data?: unknown }).data) ? ((raw as { data: T[] }).data) : []);

export const useAdminItems = (enabled = true): QueryState<PosItem[]> =>
  useQuery<PosItem[]>(`${POS_ADMIN}/items`, () => api.get<unknown>(`${POS_ADMIN}/items`).then(list<PosItem>), [], { enabled });

export const useAdminCashiers = (enabled = true): QueryState<PosCashier[]> =>
  useQuery<PosCashier[]>(`${POS_ADMIN}/cashiers`, () => api.get<unknown>(`${POS_ADMIN}/cashiers`).then(list<PosCashier>), [], { enabled });

export const useAdminEvents = (enabled = true): QueryState<PosEvent[]> =>
  useQuery<PosEvent[]>(`${POS_ADMIN}/events`, () => api.get<unknown>(`${POS_ADMIN}/events`).then(list<PosEvent>), [], { enabled });

export const useAdminTerminals = (enabled = true): QueryState<PosTerminal[]> =>
  useQuery<PosTerminal[]>(`${POS_ADMIN}/terminals`, () => api.get<unknown>(`${POS_ADMIN}/terminals`).then(list<PosTerminal>), [], { enabled });

export type SettingsResponse = { settings: PosSettings; updated: Partial<Record<PosSettingsGroup, string>> };

export const useAdminSettings = (enabled = true): QueryState<SettingsResponse> =>
  useQuery<SettingsResponse>(
    `${POS_ADMIN}/settings`,
    () =>
      api.get<unknown>(`${POS_ADMIN}/settings`).then((raw) => {
        const r = (raw && typeof raw === "object" ? raw : {}) as Partial<SettingsResponse>;
        return { settings: normalizePosSettings((r.settings ?? {}) as Partial<Record<PosSettingsGroup, unknown>>), updated: r.updated ?? {} };
      }),
    [],
    { enabled },
  );

export type LabelsResponse = { total: number; page: number; data: LabelRow[] };

export const useAdminLabels = (search: string, missingOnly: boolean, page: number): QueryState<LabelsResponse> =>
  useQuery<LabelsResponse>(
    `${POS_ADMIN}/labels`,
    () => {
      const q = new URLSearchParams();
      if (search) q.set("search", search);
      if (missingOnly) q.set("missing", "1");
      q.set("page", String(page));
      return api.get<unknown>(`${POS_ADMIN}/labels?${q.toString()}`).then((raw) => {
        const r = (raw && typeof raw === "object" ? raw : {}) as Partial<LabelsResponse>;
        return { total: Number(r.total ?? 0), page: Number(r.page ?? 1), data: Array.isArray(r.data) ? r.data : [] };
      });
    },
    [search, missingOnly, page],
    { keepPreviousData: true },
  );

export const rm = (sen: number | null | undefined): string => (sen == null ? "" : (sen / 100).toFixed(2));
export const toSen = (rmText: string): number | null => {
  const n = Number(String(rmText).replace(/[^0-9.-]/g, ""));
  return rmText.trim() === "" || !Number.isFinite(n) ? null : Math.round(n * 100);
};


export type SyncStatusWord = "SYNCED" | "PENDING" | "PENDING > 3D" | "DATA LOST" | "INACTIVE" | "NOT PREPARED";

export type SyncTerminal = {
  id: number; code: string; device_name: string | null; active: boolean; project_id: number | null; event_name: string | null; event_start: string | null; event_end: string | null;
  prepared_at: string | null; last_seen_at: string | null; last_sync_at: string | null; pending_count: number; pending_amount_sen: number;
  last_known_pending_count: number; last_known_pending_sen: number; db_empty_at: string | null;
  platform: string | null; printer: string | null; app_version: string | null; receipt_counter: number; status_word: SyncStatusWord;
};

export type SyncAlert = {
  id: number; type: string; title: string; level: "CRITICAL" | "AMBER"; terminal_id: number | null; terminal_code: string | null; project_id: number | null; event_name: string | null;
  detail: Record<string, unknown>; email_sent_at: string | null; last_resent_at: string | null; resolved_at: string | null; created_at: string;
};

export type SyncStatus = {
  thresholds: { pending_days: number; event_end_days: number; alert_email: string; heartbeat_minutes: number };
  kpis: { terminals_active: number; terminals_total: number; pending_count: number; pending_sen: number; open_alerts: number; critical_alerts: number };
  terminals: SyncTerminal[];
  alerts: SyncAlert[];
  at: string;
};

export const useSyncStatus = (enabled = true): QueryState<SyncStatus> =>
  useQuery<SyncStatus>(`${POS_ADMIN}/status`, () => api.get<SyncStatus>(`${POS_ADMIN}/status`), [], { enabled });

export type BackupRowKind = "NEW" | "DUPLICATE" | "UPDATE" | "CONFLICT" | "INVALID";
export type BackupRow = { uuid: string; receipt_no: string; type: string; status: string; sold_at: string; total_sen: number; cashier_name: string; kind: BackupRowKind; reason?: string };
export type BackupSummary = { new: number; update: number; duplicate: number; conflict: number; invalid: number; new_sen: number };
export type BackupPreview = {
  terminal: { id: number; code: string; device_name: string | null; pending_count: number; db_empty_at: string | null };
  file: { exported_at: string; count: number; total_sen: number; receipt_counter: number; project_id: number; event_name: string | null };
  rows: BackupRow[];
  summary: BackupSummary;
};
export type BackupImportResult = { ok: true; accepted: number; updated: number; rejected: { uuid: string; reason?: string }[]; skipped: BackupSummary };


export type ReportFilter = { project_id: number | null; from: string; to: string; terminal: string; salesman: string; status: string };

export type ReportResponse = {
  project: { id: number; name: string; start_date: string | null; end_date: string | null } | null;
  filter: { from: string | null; to: string | null; terminal: string | null; salesman: string | null; status: string | null };
  options: { terminals: string[]; salesmen: string[] };
  totals: ReportTotals;
  stock_left: Partial<Record<string, number>>;
  stock_location: string | null;
  count: number;
  bills: ReportBill[];
};

/** One receipt behind the report's totals (backend routes/lib/pos-report.ts reportBills). */
export type ReportBill = {
  uuid: string; receipt_no: string; sold_at: string; terminal_code: string; cashier_name: string | null; salesman_name: string | null;
  status: PosReceiptStatus; total_sen: number;
  payments: { method: string; amount_sen: number }[];
  lines: { item_code: string; description: string; qty: number; is_foc: boolean; amount_sen: number }[];
};

export const useSalesReport = (f: ReportFilter): QueryState<ReportResponse> =>
  useQuery<ReportResponse>(
    `${POS_ADMIN}/report`,
    () => {
      const q = new URLSearchParams();
      q.set("project_id", String(f.project_id));
      if (f.from) q.set("from", f.from);
      if (f.to) q.set("to", f.to);
      if (f.terminal) q.set("terminal", f.terminal);
      if (f.salesman) q.set("salesman", f.salesman);
      if (f.status) q.set("status", f.status);
      return api.get<ReportResponse>(`${POS_ADMIN}/report?${q.toString()}`);
    },
    [f.project_id, f.from, f.to, f.terminal, f.salesman, f.status],
    { enabled: f.project_id != null, keepPreviousData: true },
  );
