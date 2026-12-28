/** Board delivery states, the top state tabs of the Delivery Planning board. */
export const DELIVERY_STATES = [
  'PENDING_DELIVERY', 'PENDING_SCHEDULE', 'OVERDUE', 'DELIVERED',
] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export type RegionCode = string;
export type RegionKey = 'ALL' | RegionCode;

export type PlanningRowType = 'so' | 'assr' | 'dp' | 'project';
export type AssrJobKind = 'customer_pickup' | 'delivery' | 'inspection';

/** One row of GET /api/scm/delivery-planning: an SO, a service-case leg, a DP job or a project leg. */
export type PlanningOrder = {
  row_type: PlanningRowType;
  dp_job_type?: string | null;
  dp_no?: string | null;
  dp_from_name?: string | null;
  assr_id: number | null;
  ref: string | null;
  job_kind: AssrJobKind | null;
  /* ASSR delivery rows only: the method (own vs supplier) is not chosen yet
     (delivery_by null), so the board shows a "Method not set" marker to prompt a
     pick (owner 2026-12-09). Optional so a cached pre-upgrade payload still
     typechecks; false / absent on every other row. */
  method_unset?: boolean | null;
  transfer_pending?: string | null;
  so_doc_no: string;
  /* An order with several delivery orders, or with goods on none yet, is several
     rows (owner 2026-12-22): one per delivery order plus Balance. Absent on every
     other row, so read the key through rowRefOf and the save target through
     soRowTarget (row-target.ts). */
  split_part?: 'do' | 'balance' | null;
  row_key?: string | null;
  row_do_id?: string | null;
  debtor_code: string | null;
  debtor_name: string | null;
  phone: string | null;
  /* Sales context (owner 2026-08-19) — who sold it + the sales venue. `agent`
     is free text (sometimes a raw UUID); resolve to a display name via
     useStaffLookup(agent, salesperson_id), never render either raw. null on
     ASSR / DP rows; project rows fill `venue` with the PMS event venue.
     Optional (`?`) so a cached pre-upgrade payload still typechecks. */
  agent?: string | null;
  salesperson_id?: string | null;
  venue?: string | null;
  branding: string | null;
  status: string;
  delivery_state: DeliveryState;
  delivery_state_override: string | null;
  /* The customer-message follow-up workflow status (owner 2026-09-22) — one of
     MESSAGE_STATUSES or null. SO rows only; null on ASSR / DP / project rows. */
  delivery_message_status: string | null;
  /* Delivery-planning admin free-text fields (owner 2026-09-22). SO rows only. */
  disposal_request: string | null;
  dp_remark: string | null;
  so_note?: string | null;
  balance_sen: number;
  balance_sen_live: number | null;
  local_total_sen: number;
  so_date: string | null;
  customer_delivery_date: string | null;
  customer_deliver_by_date?: string | null;
  /* The REAL AutoCount sales-exemption expiry (public.sales_orders.expiry_date,
     keyed by linked_ac_docno), server-derived for SO rows; null off-book and on
     synthetic (ASSR/DP/project) rows. Drives the board's "Sales Exemption Expiry
     Date" column (owner 2026-10-15). */
  ac_sales_exemption_expiry?: string | null;
  /* The FROZEN original delivery date (BUG-51). With ac_sales_exemption_expiry and
     customer_delivery_date it feeds soExemptionExpiryOf — the SAME "Sales Exemption
     Expiry Date" value the SO list shows (owner 2026-10-22). Null off-book / on
     synthetic (ASSR / DP / project) rows. */
  sales_exemption_expiry?: string | null;
  amend_date_from_customer: string | null;
  amended_delivery_date: string | null;
  amend_reason: string | null;
  amend_reason_from_customer?: string | null;
  effective_delivery_date: string | null;
  processing_date: string | null;
  /* Owner 2026-08-12 (every company since 2026-11-09) — a live PO already claims one of this SO's
     lines, so the SO is soft-locked with no processing date involved. Read by
     DeliveryFieldsDrawer's procLockActive call to route a replacement_disposal
     change into an amendment instead of a direct save. */
  po_locked: boolean | null;
  days_left: number | null;
  address: string | null;
  postcode: string | null;
  building_type: string | null;
  possession_date: string | null;
  house_type: string | null;
  replacement_disposal: string | null;
  referral: string | null;
  /* Reference (owner 2026-09-15) — the order's own reference, `mfg_sales_orders.ref`
     (AutoCount Ref, e.g. pg0791; the delivery sheet's Ref column). NOT `referral`,
     which is the HC referral channel and is empty on every order. SO rows only. */
  so_ref?: string | null;
  /* A Service-Case row's ORIGINAL order DO numbers, back-filled (owner 2026-11-11):
     the DO No. column shows these when the row has no DO of its own. ASSR rows only
     (null on SO/DP/project). An SO row's own DOs stay in delivery_orders. */
  related_do_nos?: string[] | null;
  /* PO No. (owner 2026-09-15) — the purchase orders RAISED from this SO, the
     SO list's raised-PO chips. SO rows only; absent on ASSR / DP / project rows. */
  po_nos?: string[];
  time_range: string | null;
  time_confirmed: boolean | null;
  arrival_at: string | null;
  departure_at: string | null;
  shipout_date: string | null;
  customer_delivered_date: string | null;
  eta_arriving_port: string | null;
  delivery_substatus: string | null;
  arrives_em_warehouse_date: string | null;
  /* EM cross-border transport status (owner 2026-09-23) — the ESB sea-freight
     leg + the BS last-mile leg, back-filled by the two 3PL transporters. From
     the latest DO; null when no DO. */
  em_delivery_status: string | null;
  consignment_no: string | null;
  vessel_voyage: string | null;
  etd_port_klang: string | null;
  bs_delivery_date: string | null;
  esb_remarks: string | null;
  bs_remarks: string | null;
  ctn: string | null;
  em_delivered_date: string | null;
  do_date: string | null;
  has_pod?: boolean;
  delivered_at?: string | null;
  pod_r2_key?: string | null;
  pod_lat?: number | null;
  stock_status: string;
  stock_remark: string;
  is_main_ready: boolean;
  is_ship_ready: boolean;
  company_code?: string | null;
  remark_locked?: boolean;
  region: RegionCode;
  regions: RegionCode[];
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  customer_state: string | null;
  customer_country?: string | null;
  delivered_qty: number;
  remaining_qty: number;
  crew: {
    driver: string | null; helper: string | null; lorry: string | null;
    driver_1_name: string | null; driver_1_ic: string | null; driver_1_contact: string | null;
    driver_2_name: string | null;
    helper_1_name: string | null; helper_2_name: string | null;
    lorry_plate: string | null;
    driver_1_typed?: boolean;
  } | null;
  delivery_orders: Array<{ id: string; do_number: string; status: string }>;
  /* ── Arrangement pipeline (owner spec 2026-08-07) — DERIVED server-side by
     backend lib/arrangement-stage.ts and stamped on every row; the frontends
     read the field and never re-derive (one shared logic layer):
       PENDING_DATE  — in Pending Schedule, delivery date not yet confirmed
                       (amended_delivery_date null) → Delivery Date Arrangement.
       PENDING_TIME  — date confirmed, not on a live trip → the Delivery Time
                       Arrangement inbox. (== "Date arranged" on the date side.)
       TIME_ARRANGED — assigned onto a non-CANCELLED trip.
     null outside Pending Schedule. Optional (`?`) so a cached pre-upgrade
     payload still typechecks; a missing field degrades to the un-split view. */
  arrangement_stage?: ArrangementStage | null;
  trip_id?: string | null;
  trip_no?: string | null;
  trip_date?: string | null;
  trip_stop_no?: number | null;
  trip_eta_offset_s?: number | null;
};

export type ArrangementStage = 'PENDING_DATE' | 'PENDING_TIME' | 'TIME_ARRANGED';


export type FleetDayWarehouse = {
  id: string;
  name: string;
  code: string | null;
};

export type FleetDayStop = {
  id: string;
  stop_no: number;
  stop_type: string;
  customer_name: string | null;
  address: string | null;
  phone: string | null;
  house_type: string | null;
  earliest_time: string | null;
  latest_time: string | null;
  access_note: string | null;
  eta_offset_s: number | null;
  leg_distance_m: number | null;
  revenue_sen: number;
  lat: number | null;
  lng: number | null;
  geocoded: boolean;
};

export type FleetDayTrip = {
  id: string;
  trip_no: string | null;
  trip_date: string | null;
  status: string;
  is_outsourced: boolean;
  total_distance_km: number | null;
  planned_depart_at: string | null;
  clock_in_at: string | null;
  clock_out_at: string | null;
  lorry: { id: string; plate: string } | null;
  driver: { id: string; name: string } | null;
  helpers: Array<{ id: string; name: string }>;
  warehouse: FleetDayWarehouse | null;
  depot: { lat: number; lng: number } | null;
  total_revenue_sen: number;
  total_drops: number;
  total_delivered: number;
  total_with_pod: number;
  stops: FleetDayStop[];
};

export type FleetDayResponse = {
  date: string;
  configured: boolean;
  warehouses: FleetDayWarehouse[];
  trips: FleetDayTrip[];
};

/** The driver master fields the lorry cards read (a subset of the /drivers row). */
export type FleetDayDriver = { id: string; name: string; full_name?: string | null; phone: string; ic_number: string | null };
