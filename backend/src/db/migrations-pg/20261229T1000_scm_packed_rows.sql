-- 20261229T1000_scm_packed_rows.sql
--
-- Lets PostgREST send a list answer compressed. A request that accepts
-- application/vnd.houzs.packed gets its rows through scm.packed_rows; every other
-- request is answered exactly as before. pgcrypto is used only as a compressor and
-- the key protects nothing. Adds objects only: no table, view or row is changed.
-- A hyperdrive% login (staging has one, production has none) may also use schema extensions.
--
-- The answer is a run of [int4 length][message]; length 0 means the rest is plain.
-- Rows are sealed every 32 kB. Each row copies the answer so far, so time grows with
-- the square of the row count: fine for PostgREST's 1,000-row page, not for exports.
--
-- REVERSAL: set REST_PACKED to "off" and deploy first, then
--   DROP AGGREGATE scm.packed_rows(anyelement);
--   DROP FUNCTION scm.packed_finish(bytea[]), scm.packed_step(bytea[], anyelement), scm.packed_seal(bytea);
--   DROP DOMAIN scm."application/vnd.houzs.packed";
--   NOTIFY pgrst, 'reload schema';
--   Leave pgcrypto and the grant on schema extensions: DB_PACKED uses them too.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

DO $$ BEGIN
  CREATE DOMAIN scm."application/vnd.houzs.packed" AS bytea;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION scm.packed_seal(p_json bytea) RETURNS bytea
LANGUAGE sql VOLATILE PARALLEL SAFE SET search_path = '' AS $$
  SELECT pg_catalog.int4send(pg_catalog.octet_length(m)) || m
    FROM (SELECT extensions.pgp_sym_encrypt_bytea(p_json, 'houzs-packed-not-a-secret',
      'cipher-algo=aes128, compress-algo=2, compress-level=6, s2k-mode=0') AS m) s
$$;

CREATE OR REPLACE FUNCTION scm.packed_step(p_state bytea[], p_row anyelement) RETURNS bytea[]
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  v_open bytea := p_state[1] || pg_catalog.convert_to(',' || pg_catalog.row_to_json(p_row)::text, 'UTF8');
BEGIN
  IF pg_catalog.octet_length(v_open) > 32768 THEN
    RETURN ARRAY[''::bytea, p_state[2] || scm.packed_seal(v_open)];
  END IF;
  RETURN ARRAY[v_open, p_state[2]];
END
$$;

CREATE OR REPLACE FUNCTION scm.packed_finish(p_state bytea[]) RETURNS scm."application/vnd.houzs.packed"
LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
BEGIN
  IF p_state[2] = ''::bytea AND pg_catalog.octet_length(p_state[1]) < 1024 THEN
    RETURN pg_catalog.int4send(0) || p_state[1];
  END IF;
  RETURN p_state[2] || CASE WHEN p_state[1] = ''::bytea THEN ''::bytea ELSE scm.packed_seal(p_state[1]) END;
END
$$;

CREATE OR REPLACE AGGREGATE scm.packed_rows(anyelement) (
  SFUNC = scm.packed_step, STYPE = bytea[], INITCOND = '{"",""}', FINALFUNC = scm.packed_finish
);

REVOKE EXECUTE ON FUNCTION scm.packed_seal(bytea), scm.packed_step(bytea[], anyelement), scm.packed_finish(bytea[]), scm.packed_rows(anyelement) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION scm.packed_seal(bytea), scm.packed_step(bytea[], anyelement), scm.packed_finish(bytea[]), scm.packed_rows(anyelement) TO service_role;

DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname LIKE 'hyperdrive%' LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA extensions TO %I', r.rolname);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
