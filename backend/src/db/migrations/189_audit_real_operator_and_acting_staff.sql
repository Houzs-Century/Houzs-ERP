-- 189_audit_real_operator_and_acting_staff -- D1 test mirror of
-- migrations-pg/20261213T0528_audit_real_operator_and_acting_staff (public
-- tables only; the scm audit tables are Supabase-only).

ALTER TABLE sessions ADD COLUMN impersonator_user_id INTEGER;
ALTER TABLE sessions ADD COLUMN acting_staff_name TEXT;
ALTER TABLE audit_events ADD COLUMN impersonator_id INTEGER;
ALTER TABLE audit_events ADD COLUMN impersonator_email TEXT;
ALTER TABLE audit_events ADD COLUMN acting_staff_name TEXT;
