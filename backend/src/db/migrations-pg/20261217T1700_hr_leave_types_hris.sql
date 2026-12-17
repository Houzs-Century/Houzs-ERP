-- 20261217T1700_hr_leave_types_hris.sql
-- HR Leave takes the HRIS leave types (owner 2026-12-17): the attendance and
-- leave-request checks accept all 11 HRIS types instead of 3. A leave request
-- can also be a half day (AM / PM), carry attachments, or be a medical / dental
-- claim with an amount that payroll pays in payroll_period. A half-day leave is
-- marked on the attendance day beside the punches instead of replacing them.
--
-- No seed here. Existing rows keep their values: ANNUAL_LEAVE, MEDICAL_LEAVE and
-- UNPAID_LEAVE stay valid in both checks.
--
-- REVERSAL: (only while no row uses a new value)
--   ALTER TABLE public.hr_attendance DROP COLUMN IF EXISTS half_leave_status, DROP COLUMN IF EXISTS half_leave_period;
--   ALTER TABLE public.hr_leave_requests DROP COLUMN IF EXISTS half, DROP COLUMN IF EXISTS attachments,
--     DROP COLUMN IF EXISTS claim_amount_sen, DROP COLUMN IF EXISTS payroll_period;
--   ALTER TABLE public.hr_attendance DROP CONSTRAINT hr_attendance_status_check,
--     ADD CONSTRAINT hr_attendance_status_check CHECK (status IN ('PRESENT', 'ABSENT', 'HALF_DAY', 'MEDICAL_LEAVE', 'ANNUAL_LEAVE', 'REST_DAY', 'UNPAID_LEAVE'));
--   ALTER TABLE public.hr_leave_requests DROP CONSTRAINT hr_leave_requests_type_check,
--     ADD CONSTRAINT hr_leave_requests_type_check CHECK (leave_status IN ('ANNUAL_LEAVE', 'MEDICAL_LEAVE', 'UNPAID_LEAVE'));

ALTER TABLE public.hr_attendance DROP CONSTRAINT IF EXISTS hr_attendance_status_check;
ALTER TABLE public.hr_attendance ADD CONSTRAINT hr_attendance_status_check CHECK (status IN (
  'PRESENT', 'ABSENT', 'HALF_DAY', 'REST_DAY',
  'ANNUAL_LEAVE', 'MEDICAL_LEAVE', 'HOSPITALISATION_LEAVE', 'COMPASSIONATE_LEAVE', 'BIRTHDAY_LEAVE', 'EMERGENCY_LEAVE',
  'MARRIAGE_LEAVE', 'MATERNITY_LEAVE', 'PATERNITY_LEAVE', 'UNPAID_LEAVE', 'OFF_IN_LIEU'
));
ALTER TABLE public.hr_attendance ADD COLUMN IF NOT EXISTS half_leave_status text;
ALTER TABLE public.hr_attendance ADD COLUMN IF NOT EXISTS half_leave_period text;
ALTER TABLE public.hr_attendance DROP CONSTRAINT IF EXISTS hr_attendance_half_leave_check;
ALTER TABLE public.hr_attendance ADD CONSTRAINT hr_attendance_half_leave_check CHECK (
  (half_leave_status IS NULL AND half_leave_period IS NULL)
  OR (half_leave_status IN ('ANNUAL_LEAVE', 'EMERGENCY_LEAVE', 'UNPAID_LEAVE') AND half_leave_period IN ('AM', 'PM'))
);

ALTER TABLE public.hr_leave_requests DROP CONSTRAINT IF EXISTS hr_leave_requests_type_check;
ALTER TABLE public.hr_leave_requests ADD CONSTRAINT hr_leave_requests_type_check CHECK (leave_status IN (
  'ANNUAL_LEAVE', 'MEDICAL_LEAVE', 'HOSPITALISATION_LEAVE', 'COMPASSIONATE_LEAVE', 'BIRTHDAY_LEAVE', 'EMERGENCY_LEAVE',
  'MARRIAGE_LEAVE', 'MATERNITY_LEAVE', 'PATERNITY_LEAVE', 'UNPAID_LEAVE', 'OFF_IN_LIEU',
  'MEDICAL_CLAIM', 'DENTAL_CLAIM'
));
ALTER TABLE public.hr_leave_requests ADD COLUMN IF NOT EXISTS half text;
ALTER TABLE public.hr_leave_requests ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.hr_leave_requests ADD COLUMN IF NOT EXISTS claim_amount_sen bigint;
ALTER TABLE public.hr_leave_requests ADD COLUMN IF NOT EXISTS payroll_period text;
ALTER TABLE public.hr_leave_requests DROP CONSTRAINT IF EXISTS hr_leave_requests_half_check;
ALTER TABLE public.hr_leave_requests ADD CONSTRAINT hr_leave_requests_half_check CHECK (half IS NULL OR (half IN ('AM', 'PM') AND start_date = end_date));
ALTER TABLE public.hr_leave_requests DROP CONSTRAINT IF EXISTS hr_leave_requests_claim_check;
ALTER TABLE public.hr_leave_requests ADD CONSTRAINT hr_leave_requests_claim_check CHECK (
  (leave_status IN ('MEDICAL_CLAIM', 'DENTAL_CLAIM')) = (claim_amount_sen IS NOT NULL AND claim_amount_sen > 0)
);
CREATE INDEX IF NOT EXISTS idx_hr_leave_requests_claim_period ON public.hr_leave_requests (company_id, payroll_period) WHERE payroll_period IS NOT NULL;
