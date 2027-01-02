-- 20270102T2000_sales_entry_money_exact.sql
-- REVERSAL: the values fit double precision unchanged, so the type can be put back with no loss:
--   ALTER TABLE public.sales_entries ALTER COLUMN amount TYPE double precision, ALTER COLUMN deposit_amount TYPE double precision;
--   The backend reads both columns the same way on either type (#7243), so the code does not have to be
--   reverted with it.
--
-- WHAT THIS CHANGES: sales_entries.amount and sales_entries.deposit_amount go from double precision
--   (approximate) to numeric(14,2) (exact to the sen). The unit stays ringgit. No row is added or removed.
--   Read on production on 2027-01-02: 124 rows; every stored value is a whole number of sen. Totals do not move.
-- A value further than RM 0.000001 from a whole sen, a NaN or infinite value, a value of RM 10,000,000,000 or
--   more, or a view, policy, trigger or generated column that reads one of the columns stops the file before
--   anything is changed, and the message names each one. A column already numeric(14,2) is skipped.
-- LOCKS: the table is locked against reads and writes while it is rewritten (124 rows: well under a second).
--   If the lock cannot be taken within 5 seconds the file stops and nothing is changed.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  target    record;
  tbl_oid   oid;
  col_no    smallint;
  kind      text;
  bad       bigint;
  readers   text;
  problems  text[] := '{}';
  todo_tbl  text[] := '{}';
  todo_col  text[] := '{}';
  one_tbl   text;
  cols      text[];
  before    numeric[];
  after     numeric[];
BEGIN
  FOR target IN
    SELECT * FROM (VALUES
      ('sales_entries', 'amount'),
      ('sales_entries', 'deposit_amount')
    ) AS v(tbl, col)
  LOOP
    tbl_oid := to_regclass('public.' || quote_ident(target.tbl));
    IF tbl_oid IS NOT NULL THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', target.tbl);
    END IF;
    kind := NULL;
    SELECT a.attnum, format_type(a.atttypid, a.atttypmod) INTO col_no, kind
      FROM pg_attribute a
     WHERE a.attrelid = tbl_oid AND a.attname = target.col AND NOT a.attisdropped;
    IF kind IS NULL THEN
      problems := problems || format('public.%s.%s does not exist', target.tbl, target.col);
      CONTINUE;
    END IF;
    IF kind = 'numeric(14,2)' THEN
      CONTINUE;
    END IF;
    IF kind <> 'double precision' THEN
      problems := problems || format('public.%s.%s is %s, not double precision', target.tbl, target.col, kind);
      CONTINUE;
    END IF;

    EXECUTE format(
      'SELECT count(*) FROM public.%1$I
        WHERE %2$I IS NOT NULL
          AND (%2$I IN (''NaN''::float8, ''Infinity''::float8, ''-Infinity''::float8)
               OR abs(%2$I) >= 1e10
               OR abs(%2$I - round(%2$I::numeric, 2)::float8) > 0.000001)',
      target.tbl, target.col) INTO bad;
    IF bad > 0 THEN
      problems := problems || format('public.%s.%s has %s value(s) that are not a whole number of sen', target.tbl, target.col, bad);
    END IF;

    SELECT string_agg(DISTINCT what, ', ' ORDER BY what) INTO readers FROM (
      SELECT 'view ' || r.ev_class::regclass::text AS what
        FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
       WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
         AND d.refobjid = tbl_oid AND d.refobjsubid = col_no
      UNION ALL
      SELECT 'policy ' || p.polname
        FROM pg_depend d JOIN pg_policy p ON p.oid = d.objid
       WHERE d.classid = 'pg_policy'::regclass AND d.refclassid = 'pg_class'::regclass
         AND d.refobjid = tbl_oid AND d.refobjsubid = col_no
      UNION ALL
      SELECT 'trigger ' || t.tgname
        FROM pg_depend d JOIN pg_trigger t ON t.oid = d.objid
       WHERE d.classid = 'pg_trigger'::regclass AND d.refclassid = 'pg_class'::regclass
         AND d.refobjid = tbl_oid AND d.refobjsubid = col_no
      UNION ALL
      SELECT 'generated column ' || g.attname
        FROM pg_depend d
        JOIN pg_attrdef ad ON ad.oid = d.objid
        JOIN pg_attribute g ON g.attrelid = ad.adrelid AND g.attnum = ad.adnum
       WHERE d.classid = 'pg_attrdef'::regclass AND d.refclassid = 'pg_class'::regclass
         AND d.refobjid = tbl_oid AND d.refobjsubid = col_no AND g.attgenerated <> ''
    ) found;
    IF readers IS NOT NULL THEN
      problems := problems || format('public.%s.%s is read by %s', target.tbl, target.col, readers);
    END IF;

    todo_tbl := todo_tbl || target.tbl;
    todo_col := todo_col || target.col;
  END LOOP;

  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'Nothing was changed. %.', array_to_string(problems, '; ');
  END IF;

  FOR one_tbl IN SELECT DISTINCT t FROM unnest(todo_tbl) AS t ORDER BY t LOOP
    SELECT array_agg(c ORDER BY ord) INTO cols
      FROM unnest(todo_tbl, todo_col) WITH ORDINALITY AS u(t, c, ord) WHERE t = one_tbl;

    EXECUTE format('SELECT ARRAY[%s] FROM public.%I',
      (SELECT string_agg(format('count(%1$I)::numeric, coalesce(sum(round(%1$I::numeric, 2)), 0)', c), ', ') FROM unnest(cols) AS c),
      one_tbl) INTO before;

    EXECUTE format('ALTER TABLE public.%I %s', one_tbl,
      (SELECT string_agg(format('ALTER COLUMN %1$I TYPE numeric(14,2) USING round(%1$I::numeric, 2)', c), ', ') FROM unnest(cols) AS c));

    EXECUTE format('SELECT ARRAY[%s] FROM public.%I',
      (SELECT string_agg(format('count(%1$I)::numeric, coalesce(sum(%1$I), 0)', c), ', ') FROM unnest(cols) AS c),
      one_tbl) INTO after;

    IF before IS DISTINCT FROM after THEN
      RAISE EXCEPTION 'Nothing was changed. public.% did not keep its counts and totals: before %, after %.', one_tbl, before, after;
    END IF;
  END LOOP;
END $$;

ANALYZE public.sales_entries (amount, deposit_amount);
