/* Employees & Attendance (HC-0125) reads and writes over /api/hr/*, typed once
 * for every tab. Money is integer sen on the wire; the tabs show RM. */
import { api } from "../../api/client";
import { useQuery, type QueryState } from "../../hooks/useQuery";
import type { EmployeeInput } from "../../vendor/shared/hr-employee";
import type { PayRuleVersion, PayRulesConfig } from "../../vendor/shared/hr-pay-rules";
import type { AttendanceStatus } from "../../vendor/shared/hr-attendance";
import type { StatutoryAge } from "../../vendor/shared/hr-payroll";
import type { OtDayDetail } from "./otDetail";
import type { TripAmounts, TripCommission, TripEventType, TripJobType, TripKind, TripPay, TripPayLine, TripRates, TripRowPay } from "../../vendor/shared/hr-trip-pay";
import type { KpiRating, KpiRole } from "../../vendor/shared/hr-kpi";

export const HR = "/api/hr";

export type Employee = EmployeeInput & {
  id: number;
  userName: string | null;
  userEmail: string | null;
  departmentName: string | null;
  updatedAt: string;
};

export type ErpAccount = {
  id: number;
  name: string | null;
  email: string;
  phone: string | null;
  department_id: number | null;
  position: string | null;
  linkedEmpNo: string | null;
};

export type EmployeeOptions = {
  accounts: ErpAccount[];
  departments: { id: number; name: string }[];
  nextEmpNo: { staff: string; outsource: string };
};

export type SalaryRow = { id: number; effectiveFrom: string; basicSalarySen: number; note: string | null; createdAt: string };
export type PublicHoliday = { date: string; name: string | null };
export type PayRulesResponse = { versions: PayRuleVersion[]; defaults: PayRulesConfig; effectiveToday: PayRulesConfig; today: string };

export const useEmployees = (): QueryState<{ employees: Employee[]; canManage: boolean }> =>
  useQuery(`${HR}/employees`, () => api.get<{ employees: Employee[]; canManage: boolean }>(`${HR}/employees`));

export const useEmployeeOptions = (enabled: boolean): QueryState<EmployeeOptions> =>
  useQuery(`${HR}/employees/options`, () => api.get<EmployeeOptions>(`${HR}/employees/options`), [], { enabled });

export type BulkLinkResult = {
  created: { id: number; empNo: string; name: string }[];
  skipped: { userId: number; name: string; reason: string }[];
};
export const bulkLinkEmployees = (userIds: number[], isOutsource: boolean): Promise<BulkLinkResult> =>
  api.post<BulkLinkResult>(`${HR}/employees/bulk-link`, { userIds, isOutsource });

/** One mapped import row on the wire: employee fields plus the optional ERP
 *  account email to link by. Money is sen, same as every other write. */
export type ImportEmployeeRow = Partial<EmployeeInput> & { accountEmail?: string | null };
export type BulkImportResult = {
  created: { index: number; id: number; empNo: string; name: string }[];
  updated: { index: number; id: number; empNo: string; name: string }[];
  errors: { index: number; message: string }[];
};
export const bulkImportEmployees = (rows: ImportEmployeeRow[]): Promise<BulkImportResult> =>
  api.post<BulkImportResult>(`${HR}/employees/bulk-import`, { rows });

export const useSalaryHistory = (employeeId: number | null): QueryState<{ history: SalaryRow[] }> =>
  useQuery(`${HR}/employees/salary-history`, () => api.get<{ history: SalaryRow[] }>(`${HR}/employees/${employeeId}/salary-history`), [employeeId], {
    enabled: employeeId != null,
  });

export const useHolidays = (): QueryState<{ holidays: PublicHoliday[] }> =>
  useQuery(`${HR}/holidays`, () => api.get<{ holidays: PublicHoliday[] }>(`${HR}/holidays`));

export const usePayRules = (): QueryState<PayRulesResponse> => useQuery(`${HR}/pay-rules`, () => api.get<PayRulesResponse>(`${HR}/pay-rules`));

export const rmFromSen = (sen: number): string => (sen / 100).toFixed(2);
export { fmtSen as fmtRm } from "../../../../shared/src/vendor/shared/format";
/** "1,800.50" / "1800.5" -> 180050 sen; NaN when not a number. */
export const senFromRm = (rm: string): number => {
  const v = Number(rm.replace(/,/g, "").trim());
  return rm.trim() === "" ? 0 : Number.isFinite(v) ? Math.round(v * 100) : Number.NaN;
};

export type PunchSide = {
  at: string;
  clock: string;
  source: "PHONE" | "MANUAL" | "AUTO" | null;
  geo: "IN" | "OUT" | "NONE" | null;
  siteName: string | null;
  distanceM: number | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  hasPhoto: boolean;
};
export type AttendanceDay = {
  id: number;
  employeeId: number;
  workDate: string;
  status: AttendanceStatus;
  halfLeave: string | null;
  in: PunchSide | null;
  out: PunchSide | null;
  open: boolean;
  forgotOut: boolean;
  shiftEndMin: number;
  segments: { in: PunchSide; out: PunchSide | null }[];
  lateMin: number;
  lateBeforeAdjustMin?: number | null;
  regularMin: number;
  otMin: number;
  shortfallMin: number;
  spanMin: number | null;
  notes: string | null;
};
export type AttendanceRowOut = {
  employee: { id: number; empNo: string; name: string; position: string; department: string | null; linked: boolean; status: string };
  day: AttendanceDay | null;
};
export type AttendanceResponse = {
  date: string;
  today: string;
  shift: { startMin: number; endMin: number; lateGraceMin: number };
  rows: AttendanceRowOut[];
  sitesConfigured: number;
  canManage: boolean;
};
export type PunchSiteOut = { id: number; name: string; lat: number; lng: number; radiusM: number; active: boolean };
export type PunchSettings = { requireSelfie: boolean; requireOnSite: boolean };
export type PunchSitesResponse = { sites: PunchSiteOut[]; settings: PunchSettings; canManage: boolean };

export const useAttendance = (date: string): QueryState<AttendanceResponse> =>
  useQuery(`${HR}/attendance`, () => api.get<AttendanceResponse>(`${HR}/attendance?date=${encodeURIComponent(date)}`), [date]);

export type AttendanceTransaction = {
  employeeId: number;
  empNo: string;
  name: string;
  department: string | null;
  workDate: string;
  shiftStart: string;
  shiftEnd: string;
  restDay: boolean;
  holiday: string | null;
  earlyOutMin: number;
  day: AttendanceDay | null;
};
export type AttendanceTransactionsResponse = { from: string; to: string; rows: AttendanceTransaction[]; canManage: boolean };

export const useAttendanceTransactions = (from: string, to: string): QueryState<AttendanceTransactionsResponse> =>
  useQuery(`${HR}/attendance/transactions`, () => api.get<AttendanceTransactionsResponse>(`${HR}/attendance/transactions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`), [from, to]);

export const usePunchSites = (): QueryState<PunchSitesResponse> =>
  useQuery(`${HR}/punch-sites`, () => api.get<PunchSitesResponse>(`${HR}/punch-sites`));

export const savePunchSettings = (s: PunchSettings): Promise<{ ok: boolean; settings: PunchSettings }> =>
  api.put(`${HR}/punch-settings`, s);

export type WorkDay = {
  attendanceId: number;
  employeeId: number;
  workDate: string;
  status: AttendanceStatus;
  halfLeave: string | null;
  clockIn: string | null;
  clockOut: string | null;
  outSource: "PHONE" | "MANUAL" | "AUTO" | null;
  punchHours: number | null;
  lateMin: number;
};
export type HoursEntry = { id: number; attendanceId: number; employeeId: number; workDate: string; departmentId: number | null; hours: number; source: "AUTO" | "MANUAL"; notes: string | null };
export type WorkingHoursResponse = {
  from: string;
  to: string;
  employees: { id: number; empNo: string; name: string; departmentId: number | null; status: string; hoursPerDay: number }[];
  departments: { id: number; name: string }[];
  days: WorkDay[];
  entries: HoursEntry[];
  canManage: boolean;
};
export type LaborLine = { hours: number; otHours: number; costSen: number; otCostSen: number };
export type LaborCostResponse = {
  from: string;
  to: string;
  totals: LaborLine & { employees: number };
  byDepartment: (LaborLine & { departmentId: number | null; name: string; headcount: number })[];
  byEmployee: (LaborLine & { employeeId: number; empNo: string; name: string; departmentName: string; days: number; payMode: "MONTHLY" | "DAILY"; salaryMissing: boolean })[];
  canManage: boolean;
};
export type HourDeduction = { id: number; employeeId: number; empNo: string; name: string; workDate: string; hours: number; source: "AUTO" | "MANUAL"; note: string | null; cancelledAt: string | null };

export const useWorkingHours = (from: string, to: string): QueryState<WorkingHoursResponse> =>
  useQuery(`${HR}/working-hours`, () => api.get<WorkingHoursResponse>(`${HR}/working-hours?from=${from}&to=${to}`), [from, to]);

export const useLaborCost = (from: string, to: string): QueryState<LaborCostResponse> =>
  useQuery(`${HR}/labor-cost`, () => api.get<LaborCostResponse>(`${HR}/labor-cost?from=${from}&to=${to}`), [from, to]);

export const useHourDeductions = (period: string): QueryState<{ period: string; deductions: HourDeduction[]; totalHours: number; canManage: boolean }> =>
  useQuery(`${HR}/hour-deductions`, () => api.get<{ period: string; deductions: HourDeduction[]; totalHours: number; canManage: boolean }>(`${HR}/hour-deductions?period=${period}`), [period]);

export type Payslip = {
  id: number | null;
  employeeId: number;
  period: string;
  status: "DRAFT" | "APPROVED" | "PAID";
  empNo: string;
  employeeName: string;
  departmentName: string | null;
  payMode: "MONTHLY" | "DAILY";
  fullSalarySen: number;
  dayRateSen: number;
  hourRateSen: number;
  daysWorked: number;
  absentDays: number;
  absenceDeductionSen: number;
  shortHours: number;
  shortHourDeductionSen: number;
  basicEarnedSen: number;
  otWeekdayHours: number;
  otSundayHours: number;
  otHolidayHours: number;
  otWeekdayPaySen: number;
  otSundayPaySen: number;
  otHolidayPaySen: number;
  otPaySen: number;
  allowancesSen: number;
  commissionSen: number;
  tripAllowanceSen: number;
  backpaySen: number;
  grossSen: number;
  epfEmployeeSen: number;
  epfEmployerSen: number;
  socsoEmployeeSen: number;
  socsoEmployerSen: number;
  skbbkEmployeeSen: number;
  eisEmployeeSen: number;
  eisEmployerSen: number;
  pcbSen: number;
  pcbStatus: "DISABLED" | "COMPUTED" | "ZERO_PROVEN" | "UNKNOWN";
  statutoryEmployeeSen: number;
  advanceSen: number;
  penaltySen: number;
  netSen: number;
  paymentMethod: "TRANSFER" | "CASH";
  bankName: string | null;
  bankAccount: string | null;
  detail: {
    payPeriod?: { from: string; to: string };
    absentDates: string[];
    daysAfterCycle?: number;
    daysAfterCyclePaySen?: number;
    paidLeaveDates?: string[];
    otDays: OtDayDetail[];
    advanceDates: string[];
    pcbNote: string;
    statutoryAge?: StatutoryAge | null;
    allowances?: { kind: AllowanceKind; label: string; amountSen: number; note: string | null }[];
    trip?: { commission: TripCommission; lines: Omit<TripPayLine, "category" | "items">[] } | null;
  };
  approvedAt: string | null;
  paidAt: string | null;
};
export type PayrollResponse = {
  period: string;
  cycle: { from: string; to: string };
  stored: boolean;
  projected: boolean;
  locked: boolean;
  status: "DRAFT" | "APPROVED" | "PAID" | "MIXED" | null;
  monthFinished: boolean;
  slips: Payslip[];
  canManage: boolean;
  canApprove: boolean;
};
export type Advance = {
  id: number;
  employeeId: number;
  empNo: string;
  name: string;
  date: string;
  amountSen: number;
  installmentSen: number | null;
  thisMonthSen: number;
  remainingSen: number;
  note: string | null;
  status: "UNSETTLED" | "SETTLED";
};
export type Penalty = {
  id: number;
  penaltyNo: string;
  date: string;
  reference: string | null;
  reason: string;
  remarks: string | null;
  status: "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "POSTED";
  createdBy: number | null;
  createdByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedReason: string | null;
  lines: { id: number; employeeId: number; empNo: string; name: string; amountSen: number; payrollPeriod: string | null; posted: boolean }[];
};

export type LateDay = {
  workDate: string;
  shiftStart: string;
  clockIn: string;
  punchLateMin: number;
  lateMin: number;
  adjustment: { lateMin: number; reason: string; byName: string | null } | null;
};
export type LateDaysResponse = { from: string; to: string; days: LateDay[]; lateDays: number; forfeitOver: number; lateFromMin: number; locked: boolean; canManage: boolean };
export const useLateDays = (period: string, employeeId: number): QueryState<LateDaysResponse> =>
  useQuery(`${HR}/late-days`, () => api.get<LateDaysResponse>(`${HR}/late-days?period=${period}&employeeId=${employeeId}`), [period, employeeId]);

type OtFigure = { startHHMM: string; endHHMM: string; reason: string };
export const addOvertime = (body: OtFigure & { employeeId: number; workDate: string }): Promise<{ id: number }> => api.post(`${HR}/overtime`, body);
export const changeOvertime = (id: number, body: OtFigure): Promise<unknown> => api.put(`${HR}/overtime/${id}`, body);
export const unconfirmOvertime = (id: number, reason: string): Promise<unknown> => api.post(`${HR}/overtime/${id}/unconfirm`, { reason });

export const usePayroll = (period: string): QueryState<PayrollResponse> => useQuery(`${HR}/payroll`, () => api.get<PayrollResponse>(`${HR}/payroll?period=${period}`), [period]);
export const useAdvances = (period: string): QueryState<{ period: string; advances: Advance[]; totalSen: number; canManage: boolean }> =>
  useQuery(`${HR}/advances`, () => api.get<{ period: string; advances: Advance[]; totalSen: number; canManage: boolean }>(`${HR}/advances?period=${period}`), [period]);
export const usePenalties = (): QueryState<{ penalties: Penalty[]; me: number; canManage: boolean; canApprove: boolean }> =>
  useQuery(`${HR}/penalties`, () => api.get<{ penalties: Penalty[]; me: number; canManage: boolean; canApprove: boolean }>(`${HR}/penalties`));

export const ALLOWANCE_KINDS = [
  { value: "LEADERSHIP", label: "Leadership allowance" },
  { value: "TRANSPORT", label: "Transport allowance" },
  { value: "OVERNIGHT", label: "Overnight allowance" },
  { value: "KPI", label: "KPI allowance" },
  { value: "ATTENDANCE", label: "Attendance allowance (per day)" },
  { value: "OTHER", label: "Allowance" },
  { value: "BACKPAY", label: "Backpay (company advance)" },
] as const;
export type AllowanceKind = (typeof ALLOWANCE_KINDS)[number]["value"];
export type Allowance = {
  id: number;
  employeeId: number;
  empNo: string;
  name: string;
  kind: AllowanceKind;
  label: string;
  amountSen: number;
  fromPeriod: string;
  untilPeriod: string | null;
  note: string | null;
};
export type AllowancesResponse = { period: string; allowances: Allowance[]; paidSen: number; deductedSen: number; locked: boolean; canManage: boolean };
export const useAllowances = (period: string): QueryState<AllowancesResponse> =>
  useQuery(`${HR}/allowances`, () => api.get<AllowancesResponse>(`${HR}/allowances?period=${period}`), [period]);

/* ── KPI appraisal (HC-0125) ──────────────────────────────────────────── */
export type { KpiRating, KpiRole } from "../../vendor/shared/hr-kpi";
export type KpiMetric = { id: number; name: string; target: string; weightBp: number; sortOrder: number; active: boolean };
export type KpiTier = { id: number; minScoreX100: number; maxScoreX100: number; label: string; supervisorAmountSen: number; staffAmountSen: number; sortOrder: number };
export type KpiConfigResponse = { metrics: KpiMetric[]; tiers: KpiTier[]; canManage: boolean };
export type KpiReview = {
  id: number;
  employeeId: number;
  period: string;
  role: KpiRole;
  status: "DRAFT" | "CONFIRMED";
  scores: KpiRating[];
  finalScoreX100: number | null;
  tierLabel: string | null;
  amountSen: number | null;
};
export type KpiReviewRow = KpiReview & { empNo: string; name: string };
export type KpiReviewResponse = { review: KpiReview | null; locked: boolean; canManage: boolean };
/** Someone on the month's payroll. A leaver's slip pays `share` of a monthly allowance; null pays it in full. */
export type KpiPerson = { employeeId: number; share: { days: number; of: number } | null };
export type KpiReviewsResponse = { period: string; people: KpiPerson[]; reviews: KpiReviewRow[]; locked: boolean; canManage: boolean };

export const useKpiConfig = (): QueryState<KpiConfigResponse> => useQuery(`${HR}/kpi/config`, () => api.get<KpiConfigResponse>(`${HR}/kpi/config`));
export const useKpiReviews = (period: string): QueryState<KpiReviewsResponse> =>
  useQuery(`${HR}/kpi/reviews`, () => api.get<KpiReviewsResponse>(`${HR}/kpi/reviews?period=${period}`), [period]);
export const useKpiReview = (employeeId: number | null, period: string): QueryState<KpiReviewResponse> =>
  useQuery(`${HR}/kpi/review`, () => api.get<KpiReviewResponse>(`${HR}/kpi/review?employeeId=${employeeId}&period=${period}`), [employeeId, period], { enabled: employeeId != null });

export type KpiMetricInput = { name: string; target: string; weightBp: number; sortOrder: number; active: boolean };
export type KpiTierInput = { minScoreX100: number; maxScoreX100: number; label: string; supervisorAmountSen: number; staffAmountSen: number; sortOrder: number };
export const seedKpiDefault = (): Promise<{ ok: boolean }> => api.post(`${HR}/kpi/config/seed-default`, {});
export const saveKpiMetric = (id: number | null, body: KpiMetricInput): Promise<unknown> => (id ? api.patch(`${HR}/kpi/metrics/${id}`, body) : api.post(`${HR}/kpi/metrics`, body));
export const deleteKpiMetric = (id: number): Promise<unknown> => api.del(`${HR}/kpi/metrics/${id}`);
export const saveKpiTier = (id: number | null, body: KpiTierInput): Promise<unknown> => (id ? api.patch(`${HR}/kpi/tiers/${id}`, body) : api.post(`${HR}/kpi/tiers`, body));
export const deleteKpiTier = (id: number): Promise<unknown> => api.del(`${HR}/kpi/tiers/${id}`);
export const saveKpiReview = (body: { employeeId: number; period: string; role: KpiRole; scores: KpiRating[] }): Promise<{ id: number }> => api.put(`${HR}/kpi/review`, body);
export const confirmKpiReview = (id: number): Promise<{ amountSen: number; tierLabel: string | null }> => api.post(`${HR}/kpi/review/confirm`, { id });
export const unconfirmKpiReview = (id: number): Promise<unknown> => api.post(`${HR}/kpi/review/unconfirm`, { id });

/* ── Shift groups (HC-0125) ────────────────────────────────────────────── */
export type ShiftGroup = { id: number; name: string; startMin: number; endMin: number; deliveryStartMin: number | null; deliveryEndMin: number | null; sortOrder: number; active: boolean };
export type ShiftGroupAssignee = { id: number; empNo: string; name: string; shiftGroupId: number | null };
export type ShiftGroupsResponse = { groups: ShiftGroup[]; employees: ShiftGroupAssignee[]; canManage: boolean };
export type ShiftGroupInput = { name: string; startMin: number; endMin: number; deliveryStartMin: number | null; deliveryEndMin: number | null; sortOrder: number; active: boolean };

export const useShiftGroups = (): QueryState<ShiftGroupsResponse> => useQuery(`${HR}/shift-groups`, () => api.get<ShiftGroupsResponse>(`${HR}/shift-groups`));
export const seedShiftDefault = (): Promise<{ ok: boolean }> => api.post(`${HR}/shift-groups/seed-default`, {});
export const saveShiftGroup = (id: number | null, body: ShiftGroupInput): Promise<unknown> => (id ? api.patch(`${HR}/shift-groups/${id}`, body) : api.post(`${HR}/shift-groups`, body));
export const deleteShiftGroup = (id: number): Promise<unknown> => api.del(`${HR}/shift-groups/${id}`);
export const setEmployeeShiftGroup = (employeeId: number, shiftGroupId: number | null): Promise<unknown> => api.put(`${HR}/employees/${employeeId}/shift-group`, { shiftGroupId });

export type TripPerson = { name: string; employeeId: number | null };
/** One thing Delivery Planning says differently: `from` = before (or the row), `to` = Planning now. */
export type TripChange = {
  field:
    | "trip_date" | "doc_no" | "transfer_to" | "ref_no" | "job_type" | "event_type" | "local_total_sen" | "state" | "postcode" | "lorry_plate"
    | "driver_1_name" | "driver_2_name" | "helper_1_name" | "helper_2_name"
    | "driver_1_employee_id" | "driver_2_employee_id" | "helper_1_employee_id" | "helper_2_employee_id"
    | "trip_ref" | "venue_key";
  from: string | number | null;
  to: string | number | null;
};
export type TripRowOut = {
  id: number;
  source: "SHEET" | "PLANNING" | "MANUAL";
  origin?: "DO" | "PROJECT" | "JOB" | null;
  tripDate: string;
  docNo: string;
  transferTo: string;
  refNo: string;
  kind: TripKind;
  jobType: TripJobType;
  eventType: TripEventType | null;
  localTotalSen: number;
  allowanceOverrideSen?: number | null;
  overnightOverrideSen: number | null;
  state: string;
  postcode: string;
  lorryPlate: string;
  hrEdited: boolean;
  sourceMissing: boolean;
  planning: { status: "NONE" | "UNREAD" | "SAME" | "KEPT" | "DIFFERS" | "GONE"; differs: TripChange[] };
  rev: string;
  checkedAt: string | null;
  checkedBy: string | null;
  changes: { kind: "APPLIED" | "HELD" | "GONE" | "BACK"; changes: TripChange[]; at: string }[];
  pay: TripRowPay;
  driver1: TripPerson;
  driver2: TripPerson;
  helper1: TripPerson;
  helper2: TripPerson;
  matched: { driver1?: number | null; driver2?: number | null; helper1?: number | null; helper2?: number | null };
};
export type TripPersonPay = TripPay & {
  empNo: string;
  name: string;
  missed: { days: number; dates: string[]; override: number | null; note: string | null; noAttendance: boolean } | null;
  handSet: { set: TripAmounts; computed: { [K in keyof TripAmounts]: number }; note: string | null } | null;
};
export type TripPayResponse = {
  month: string;
  first: string;
  last: string;
  locked: boolean;
  rates: TripRates;
  rows: TripRowOut[];
  people: TripPersonPay[];
  unmatched: { name: string; rows: number }[];
  totals: { commissionSen: number; allowanceSen: number; jobAllowanceSen: number; outstationSen: number; overnightSen: number };
  sources: string[];
  planningReadAt: string | null;
  canManage: boolean;
};
export const useTripPay = (month: string): QueryState<TripPayResponse> =>
  useQuery(`${HR}/trip-pay`, () => api.get<TripPayResponse>(`${HR}/trip-pay?month=${month}`), [month]);

export type TripRateVersion = { id: number; effectiveFrom: string; rates: TripRates; note: string | null; createdAt: string };
export type TripRatesResponse = { versions: TripRateVersion[]; defaults: TripRates; effectiveToday: TripRates; today: string; canManage: boolean };
export const useTripRates = (): QueryState<TripRatesResponse> => useQuery(`${HR}/trip-rates`, () => api.get<TripRatesResponse>(`${HR}/trip-rates`));
