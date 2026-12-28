-- 194_users_can_view_other_sales -- D1 test mirror of
-- migrations-pg/20261224T1500_users_can_view_other_sales.
-- 1 = the member sees every salesperson's Sales Orders; 0 = the usual scope.

ALTER TABLE users ADD COLUMN can_view_other_sales INTEGER NOT NULL DEFAULT 0;
