-- HC-0277: finish "Stock In Transfer Record needs no approval".
-- 20261124T1000 cleared the review state, but every Stock In row and template
-- item still carries required_perm = 'stock_in.approve'. A row with
-- required_perm stays gated everywhere: upload does not auto-tick it
-- (checklistAutoTick skips gated rows), the purchaser gets 403 "Requires
-- stock_in.approve" when ticking it done, and desktop/mobile still offer
-- Approve / Reject. Clearing the key makes it a plain purchaser upload.
-- Templates too, so new projects are not born gated (createProject copies
-- required_perm, or 'projects.approve' when requires_review = 1).
-- Idempotent. Stock OUT is untouched.
--
-- REVERSAL:
--   UPDATE project_checklist SET required_perm = 'stock_in.approve'
--    WHERE title ~* '^stock\s*in\s*transfer' AND required_perm IS NULL;
--   UPDATE project_checklist_template_items SET required_perm = 'stock_in.approve'
--    WHERE title ~* '^stock\s*in\s*transfer' AND required_perm IS NULL;

UPDATE project_checklist
   SET required_perm = NULL,
       updated_at    = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
 WHERE title ~* '^stock\s*in\s*transfer'
   AND required_perm IS NOT NULL;

UPDATE project_checklist_template_items
   SET required_perm   = NULL,
       requires_review = 0
 WHERE title ~* '^stock\s*in\s*transfer'
   AND (required_perm IS NOT NULL OR requires_review <> 0);
