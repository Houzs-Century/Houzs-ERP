-- 20261230T2100_acc_settlement_own_charge_lines.sql
-- GHL lists its own monthly fee among the card sales (owner 2026-12-30: 「帮我检查这个」
-- on a refused upload → 「做」). The fee line's net is larger than its gross (tax is
-- added on top), so the reader refused the whole report, sales included.
--
-- HOUSE STYLE. Additive, idempotent, schema-qualified. RE-CHECK THE NUMBER AT MERGE.
--
-- WHAT THIS CHANGES, and why it is safe to run against production:
--   GHL's layout (scm.acc_acquirer_config, code GHL) learns which column says what a
--   line is, and which name in it is GHL's own charge: column_map gains charge /
--   charge_values. The reader leaves such a line out and says so; Bank Recon books it
--   when the payout comes in short, as before. A layout that already has them is left
--   alone. No report on file changes: a file with such a line was refused, so none is
--   on file. Nothing posts. Code that does not know the two keys ignores them.
--
-- REVERSAL:
--   UPDATE scm.acc_acquirer_config SET column_map = column_map - 'charge' - 'charge_values' WHERE code = 'GHL';
--   GRANTS: none — no object is created or dropped.

SET search_path = public, scm;

UPDATE scm.acc_acquirer_config
   SET column_map = column_map || jsonb_build_object('charge', 'tx_code_true', 'charge_values', 'MONTHLY FEE'),
       updated_at = now()
 WHERE code = 'GHL'
   AND column_map IS NOT NULL
   AND NOT (column_map ? 'charge');
