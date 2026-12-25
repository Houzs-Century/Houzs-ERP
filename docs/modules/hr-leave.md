# HR leave

- The leave picker (types, groups, order, half day, attachment, paid) comes from HRIS: `GET /integrations/erp/leave-types`, read by `backend/src/routes/lib/hr-leave-settings.ts` with the Worker secret `HRIS_SETTINGS_KEY` (same value as `ERP_SETTINGS_KEY` on Houzs-HRIS). `GET /api/attendance/leave` returns it as `types`.
- Cache per Worker: fresh 5 minutes; after a failure HRIS is not asked again for 1 minute; 3 second timeout. On failure the last good HRIS list is kept (`hris-stale`), else the built-in list (`BUILTIN_LEAVE_SETTINGS` in `hr-leave.ts`). Leave never stops because HRIS is down.
- HR sees which list is in use on the Leave page (`settings` in the response, approvers only).
- HRIS `code` maps to the ERP status in `HRIS_LEAVE_CODE_TO_STATUS` (status is behind a database CHECK). A code with no mapping is left out of the picker and shown to HR as a notice; supporting it needs a migration.
- Approving an already-filed request validates against the built-in list, not HRIS, so a type HRIS later drops can still be approved.
- Payroll still decides paid / unpaid from `LEAVE_TYPES` in `shared/hr-attendance.ts`. HRIS `paid` only labels the picker; a difference shows as a notice.
- Employees: HRIS `employee_no` equals ERP `hr_employees.emp_no`; no link table is used.
- Notices (`services/hrRequestNotify.ts`, also make-up punch and overtime): a filed request goes to the requester's direct manager when that manager's role may decide it (the review permission or `*`), else to the desk holding the permission (`*` only when nobody does by name), never the requester, limited approvers only for their own employees; the filer is told the decision and a refusal's reason, unless they decided it. Type and dates only.
