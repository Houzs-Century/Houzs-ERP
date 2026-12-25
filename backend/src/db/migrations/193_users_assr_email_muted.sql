-- 193_users_assr_email_muted -- D1 test mirror of
-- migrations-pg/0077_assr_email_mute (the column only). Production already has
-- it; the D1 suite needs it because runAssrAlerts and runSlaEscalation read
-- users.assr_email_muted.

ALTER TABLE users ADD COLUMN assr_email_muted INTEGER NOT NULL DEFAULT 0;
