CREATE TABLE scm.packed_sample AS
SELECT g AS id, repeat('row ' || g || ' ', 12) || E' 沙发 "quoted" \\ \n' AS note, g * 1.10::numeric AS amount,
       timestamptz '2026-12-29 00:00+00' + g * interval '1 hour' AS at, jsonb_build_object('n', g, 'list', ARRAY[g, NULL]) AS detail,
       CASE WHEN g % 3 = 0 THEN NULL ELSE g END AS sometimes
  FROM generate_series(1, 1000) g;
CREATE TABLE scm.packed_parent (id int PRIMARY KEY);
CREATE TABLE scm.packed_child (id int PRIMARY KEY, parent_id int REFERENCES scm.packed_parent, name text);
INSERT INTO scm.packed_parent VALUES (1), (2);
INSERT INTO scm.packed_child VALUES (1, 1, 'a'), (2, 1, 'b');
GRANT SELECT ON scm.packed_sample, scm.packed_parent, scm.packed_child TO service_role;
