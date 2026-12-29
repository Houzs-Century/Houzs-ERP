-- Moves the review database's earlier content into its own schema and shuts it,
-- then makes the review copy's login and empty schemas. Nothing is deleted.
--
-- Extensions go to the admin-owned schema "extensions". The review copy owns
-- public and scm and rebuilds them by dropping them, and a drop takes everything
-- that depends on what is dropped, wherever it is. So nothing the earlier
-- content uses may live in a schema the copy owns.
--
-- Run by backend/scripts/review-copy-setup.mjs (STEP=archive) as the project's
-- admin, inside ONE transaction: it lands whole or not at all. Never a migration.
-- By hand:  psql -1 -v ON_ERROR_STOP=1 -c "SET review.verifier = '<SCRAM verifier>'" -f archive.sql
--
-- REVERSAL: reverse.sql, beside this file. This file records every grant and
-- setting it takes away in schema review_copy, and reverse.sql puts them back.

SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $archive$
DECLARE
  verifier   text := current_setting('review.verifier', true);
  shut_roles text[] := ARRAY['anon', 'authenticated', 'service_role', 'authenticator'];
  moves      text[][] := ARRAY[['public', 'archive_houzs_20260612'], ['scm', 'archive_houzs_20260612_scm']];
  i          int;
  src        text;
  dst        text;
  r          record;
  who        text;
  ns         oid;
BEGIN
  IF verifier IS NULL OR verifier !~ '^SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$' THEN
    RAISE EXCEPTION 'review.verifier is not set to a SCRAM-SHA-256 verifier';
  END IF;
  IF current_user = ANY (shut_roles || 'review_app'::text) THEN
    RAISE EXCEPTION 'run this as the project admin, not as %', current_user;
  END IF;
  FOREACH who IN ARRAY shut_roles LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = who) THEN
      RAISE EXCEPTION 'role % does not exist: this is not the database this file is for', who;
    END IF;
  END LOOP;
  IF to_regnamespace('archive_houzs_20260612') IS NOT NULL OR to_regnamespace('review_copy') IS NOT NULL THEN
    RAISE EXCEPTION 'the earlier content has already been moved; nothing to do';
  END IF;
  IF to_regnamespace('public') IS NULL THEN
    RAISE EXCEPTION 'there is no schema public to move';
  END IF;
  -- A login of this name is reused only if it is the one reverse.sql switched off.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'review_app'
              AND (rolcanlogin OR shobj_description(oid, 'pg_authid') IS DISTINCT FROM 'houzs store-review copy')) THEN
    RAISE EXCEPTION 'a role named review_app already exists and is not ours';
  END IF;

  CREATE SCHEMA review_copy;
  CREATE TABLE review_copy.restore (seq serial PRIMARY KEY, statement text NOT NULL);
  CREATE TABLE review_copy.moved_schema (original text PRIMARY KEY, archived text NOT NULL);
  CREATE TABLE review_copy.moved_extension (name text PRIMARY KEY, original text NOT NULL);

  FOR i IN 1 .. array_length(moves, 1) LOOP
    src := moves[i][1];
    dst := moves[i][2];
    ns := to_regnamespace(src);
    CONTINUE WHEN ns IS NULL;
    INSERT INTO review_copy.moved_schema VALUES (src, dst);

    -- 1. Record what is about to be taken away, under the ORIGINAL names.
    INSERT INTO review_copy.restore (statement)
    SELECT format('GRANT %s ON SCHEMA %I TO %s%s', a.privilege_type, src,
                  CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                  CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
      FROM pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
     WHERE n.oid = ns AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY (shut_roles)
            OR (a.grantee <> n.nspowner AND pg_get_userbyid(a.grantee) <> current_user
                AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee)));

    INSERT INTO review_copy.restore (statement)
    SELECT format('GRANT %s ON %s %I.%I TO %s%s', a.privilege_type,
                  CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, src, c.relname,
                  CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                  CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
      FROM pg_class c,
           aclexplode(coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's'::"char" ELSE 'r'::"char" END, c.relowner))) a
     WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY (shut_roles))
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e');

    INSERT INTO review_copy.restore (statement)
    SELECT format('GRANT %s (%I) ON TABLE %I.%I TO %s%s', a.privilege_type, t.attname, src, c.relname,
                  CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                  CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
      FROM pg_class c JOIN pg_attribute t ON t.attrelid = c.oid AND t.attacl IS NOT NULL, aclexplode(t.attacl) a
     WHERE c.relnamespace = ns AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY (shut_roles))
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e');

    -- regprocedure spells the schema out under this search_path, so the text stays right after the move back.
    INSERT INTO review_copy.restore (statement)
    SELECT format('GRANT %s ON ROUTINE %s TO %s%s', a.privilege_type, p.oid::regprocedure::text,
                  CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
                  CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
      FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     WHERE p.pronamespace = ns AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY (shut_roles))
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');

    -- 2. Move the whole schema: tables, sequences, functions and types together.
    EXECUTE format('ALTER SCHEMA %I RENAME TO %I', src, dst);

    -- 3. Shut it, object by object (extension members move out again below).
    EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC, anon, authenticated, service_role, authenticator', dst);
    -- Any other login granted its own way in loses it too (recorded above).
    FOR r IN
      SELECT DISTINCT pg_get_userbyid(a.grantee) AS other FROM pg_namespace n, aclexplode(n.nspacl) a
       WHERE n.oid = ns AND a.grantee <> 0 AND a.grantee <> n.nspowner AND pg_get_userbyid(a.grantee) <> current_user
         AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee)
    LOOP
      EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', dst, r.other);
      RAISE NOTICE 'role % can no longer enter %', r.other, dst;
    END LOOP;
    FOR r IN
      SELECT c.oid, c.relname, c.relkind FROM pg_class c
       WHERE c.relnamespace = ns AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
         AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    LOOP
      EXECUTE format('REVOKE ALL ON %s %I.%I FROM PUBLIC, anon, authenticated, service_role, authenticator',
                     CASE r.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, dst, r.relname);
    END LOOP;
    FOR r IN
      SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
       WHERE p.pronamespace = ns
         AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
    LOOP
      EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC, anon, authenticated, service_role, authenticator', r.signature);
    END LOOP;

    -- Default privileges travel with a renamed schema.
    FOR r IN
      SELECT d.defaclrole, pg_get_userbyid(d.defaclrole) AS maker,
             CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' END AS kind,
             a.privilege_type, a.is_grantable,
             CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END AS grantee
        FROM pg_default_acl d, aclexplode(d.defaclacl) a
       WHERE d.defaclnamespace = ns AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) = ANY (shut_roles))
    LOOP
      IF NOT pg_has_role(current_user, r.defaclrole, 'USAGE') THEN
        RAISE NOTICE 'default privileges of % in % left as they are (not ours to change; the schema itself is shut)', r.maker, dst;
        CONTINUE;
      END IF;
      INSERT INTO review_copy.restore (statement) VALUES (
        format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I GRANT %s ON %s TO %s%s', r.maker, src,
               r.privilege_type, r.kind, r.grantee, CASE WHEN r.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END));
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE %s ON %s FROM %s',
                     r.maker, dst, r.privilege_type, r.kind, r.grantee);
    END LOOP;
  END LOOP;

  -- 4. The review copy's own login and empty schemas.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'review_app') THEN
    CREATE ROLE review_app NOLOGIN NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  COMMENT ON ROLE review_app IS 'houzs store-review copy';
  EXECUTE format('ALTER ROLE review_app LOGIN CONNECTION LIMIT 10 PASSWORD %L', verifier);
  GRANT review_app TO CURRENT_USER;
  EXECUTE format('GRANT CREATE ON DATABASE %I TO review_app', current_database());
  CREATE SCHEMA public AUTHORIZATION review_app;
  CREATE SCHEMA IF NOT EXISTS scm AUTHORIZATION review_app;
  GRANT USAGE ON SCHEMA public, scm TO service_role;
  REVOKE ALL ON SCHEMA review_copy FROM PUBLIC, anon, authenticated, service_role, authenticator;

  -- Extensions that sat in a moved schema went along with the rename; move them
  -- to "extensions". A login that may not move one gets an error here, which
  -- undoes the whole file.
  CREATE SCHEMA IF NOT EXISTS extensions;
  GRANT USAGE ON SCHEMA extensions TO review_app, service_role;
  ALTER ROLE review_app SET search_path = "$user", public, extensions;
  FOR r IN
    SELECT e.extname, e.extrelocatable, m.original
      FROM review_copy.moved_schema m JOIN pg_extension e ON e.extnamespace = to_regnamespace(m.archived)
  LOOP
    IF r.extrelocatable THEN
      EXECUTE format('ALTER EXTENSION %I SET SCHEMA extensions', r.extname);
      INSERT INTO review_copy.moved_extension VALUES (r.extname, r.original);
    ELSE
      RAISE NOTICE 'extension % cannot be relocated and stays with the earlier content', r.extname;
    END IF;
  END LOOP;

  -- 5. The REST API serves these two schemas and no others.
  INSERT INTO review_copy.restore (statement)
  SELECT coalesce(
    (SELECT format('ALTER ROLE authenticator SET pgrst.db_schemas = %L', split_part(c.setting, '=', 2))
       FROM pg_db_role_setting s, unnest(s.setconfig) AS c(setting)
      WHERE s.setrole = 'authenticator'::regrole AND s.setdatabase = 0 AND c.setting LIKE 'pgrst.db\_schemas=%'),
    'ALTER ROLE authenticator RESET pgrst.db_schemas');
  ALTER ROLE authenticator SET pgrst.db_schemas = 'public, scm';

  -- 6. Prove it shut before committing.
  IF (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'extensions') = 'review_app'
     OR NOT has_schema_privilege('review_app', 'extensions', 'USAGE')
     OR NOT has_schema_privilege('service_role', 'extensions', 'USAGE') THEN
    RAISE EXCEPTION 'schema extensions is not usable as the admin-owned home of extensions; nothing was changed';
  END IF;
  FOR r IN SELECT archived FROM review_copy.moved_schema LOOP
    FOREACH who IN ARRAY (shut_roles || ARRAY['public', 'review_app']) LOOP
      IF has_schema_privilege(who, r.archived, 'USAGE') OR has_schema_privilege(who, r.archived, 'CREATE') THEN
        RAISE EXCEPTION '% can still enter %; nothing was changed', who, r.archived;
      END IF;
    END LOOP;
  END LOOP;
  -- Nothing outside may reach the moved content, whoever may use it today. A
  -- chain of views or routines, however long, starts with one of these direct
  -- links, so stopping at any of them covers the whole chain. The operator
  -- decides what to do with the object named, then runs this file again.
  --
  -- Views, materialized views and rules run with their owner's rights.
  FOR r IN
    SELECT v.oid::regclass::text AS name
      FROM pg_depend d
      JOIN pg_rewrite w ON w.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class v ON v.oid = w.ev_class
      JOIN review_copy.moved_schema m ON to_regnamespace(m.archived) = CASE d.refclassid
             WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.refobjid)
             WHEN 'pg_proc'::regclass THEN (SELECT p.pronamespace FROM pg_proc p WHERE p.oid = d.refobjid
                    AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_proc'::regclass AND e.objid = p.oid AND e.deptype = 'e'))
             WHEN 'pg_operator'::regclass THEN (SELECT o.oprnamespace FROM pg_operator o WHERE o.oid = d.refobjid
                    AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_operator'::regclass AND e.objid = o.oid AND e.deptype = 'e'))
           END
     WHERE v.relnamespace NOT IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
     LIMIT 1
  LOOP
    RAISE EXCEPTION 'view or rule on % reaches the earlier content; nothing was changed', r.name;
  END LOOP;

  -- A table elsewhere that a moved table inherits from, or is a partition of,
  -- returns the moved rows under its own grants.
  FOR r IN
    SELECT i.inhparent::regclass::text AS name
      FROM pg_inherits i
      JOIN pg_class child ON child.oid = i.inhrelid
      JOIN pg_class parent ON parent.oid = i.inhparent
     WHERE child.relnamespace IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
       AND parent.relnamespace NOT IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
     LIMIT 1
  LOOP
    RAISE EXCEPTION 'table % reaches the earlier content through its child tables; nothing was changed', r.name;
  END LOOP;

  -- A foreign table elsewhere whose options name an archived schema.
  FOR r IN
    SELECT c.oid::regclass::text AS name
      FROM pg_foreign_table f
      JOIN pg_class c ON c.oid = f.ftrelid
      JOIN review_copy.moved_schema m ON position(m.archived IN lower(array_to_string(f.ftoptions, ','))) > 0
     WHERE c.relnamespace NOT IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
     LIMIT 1
  LOOP
    RAISE EXCEPTION 'foreign table % reaches the earlier content; nothing was changed', r.name;
  END LOOP;

  -- Routines elsewhere: one bound to a moved object follows it, and one that
  -- names an archived schema looks there. One that runs with its caller's
  -- rights counts too, because a SECURITY DEFINER routine can call it.
  FOR r IN
    SELECT p.oid::regprocedure::text AS name,
           CASE WHEN p.prosecdef THEN 'SECURITY DEFINER routine' ELSE 'routine' END AS kind
      FROM pg_proc p
     WHERE p.pronamespace NOT IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
       AND (EXISTS (SELECT 1 FROM review_copy.moved_schema m
                     WHERE position(m.archived IN lower(p.prosrc || ' ' || coalesce(array_to_string(p.proconfig, ','), ''))) > 0)
         OR EXISTS (
           SELECT 1 FROM pg_depend d, review_copy.moved_schema m
            WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
              AND to_regnamespace(m.archived) = CASE d.refclassid
                    WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.refobjid)
                    WHEN 'pg_proc'::regclass THEN (SELECT pronamespace FROM pg_proc WHERE oid = d.refobjid)
                    WHEN 'pg_type'::regclass THEN (SELECT typnamespace FROM pg_type WHERE oid = d.refobjid)
                    WHEN 'pg_operator'::regclass THEN (SELECT oprnamespace FROM pg_operator WHERE oid = d.refobjid)
                    WHEN 'pg_namespace'::regclass THEN d.refobjid
                  END))
     LIMIT 1
  LOOP
    RAISE EXCEPTION '% % reaches the earlier content; nothing was changed', r.kind, r.name;
  END LOOP;
  -- A column default (or generated column) elsewhere bound to a moved object
  -- follows it, and runs for whoever inserts into that table.
  FOR r IN
    SELECT format('%s.%I', c.oid::regclass, t.attname) AS name
      FROM pg_attrdef a
      JOIN pg_class c ON c.oid = a.adrelid
      JOIN pg_attribute t ON t.attrelid = a.adrelid AND t.attnum = a.adnum
      JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = a.oid
      JOIN review_copy.moved_schema m ON to_regnamespace(m.archived) = CASE d.refclassid
             WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = d.refobjid)
             WHEN 'pg_proc'::regclass THEN (SELECT p.pronamespace FROM pg_proc p WHERE p.oid = d.refobjid
                    AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_proc'::regclass AND e.objid = p.oid AND e.deptype = 'e'))
             WHEN 'pg_operator'::regclass THEN (SELECT o.oprnamespace FROM pg_operator o WHERE o.oid = d.refobjid
                    AND NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.classid = 'pg_operator'::regclass AND e.objid = o.oid AND e.deptype = 'e'))
           END
     WHERE c.relnamespace NOT IN (SELECT to_regnamespace(archived) FROM review_copy.moved_schema)
     LIMIT 1
  LOOP
    RAISE EXCEPTION 'column default on % reaches the earlier content; nothing was changed', r.name;
  END LOOP;

  -- No login of its own may still hold a way in (superusers and this admin aside).
  FOR r IN
    SELECT DISTINCT pg_get_userbyid(a.grantee) AS other, n.nspname
      FROM review_copy.moved_schema m JOIN pg_namespace n ON n.nspname = m.archived, aclexplode(n.nspacl) a
     WHERE a.grantee <> 0 AND a.grantee <> n.nspowner AND pg_get_userbyid(a.grantee) <> current_user
       AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = a.grantee)
  LOOP
    RAISE EXCEPTION 'role % still has a grant on %; nothing was changed', r.other, r.nspname;
  END LOOP;

  NOTIFY pgrst, 'reload config';
  NOTIFY pgrst, 'reload schema';
END
$archive$;
