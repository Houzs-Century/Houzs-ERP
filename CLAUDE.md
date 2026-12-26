# Houzs ERP — working rules

Loaded into every session, so it stays short. Adding a rule means removing or merging one. Hard cap: 150 lines.

## Working with the owner
- He is not an engineer. Answer in plain Chinese: business effect first, numbers with their denominator ("1 / 11,134 张交货单"), file paths and PR numbers last.
- A judgement call (require it? charge it? allow it?): give 2–3 options with cost and a recommendation. He picks.
- A clear task: finish it (code, test, PR) without stopping to ask. Stop only for his business decision, a destructive or irreversible action, or a blocker only he can clear.
- Don't guess about production. If an answer depends on live data, query it read-only first, or say plainly that it is not verified.

## Working fast
- One requirement = one branch = one PR. Fix-ups go into the same PR before merge, not into follow-up PRs.
- Read only what you need: grep, then read the line range. Never open a 5,000+ line file whole (`frontend/src/pages/Projects.tsx`, `backend/src/scm/routes/mfg-sales-orders.ts`).
- Before changing a module, skim `docs/modules/<module>.md` (short, current rules only). Map of the repo: `docs/CODEBASE-MAP.md`.
- Start a new branch from freshly-fetched `origin/main` (`git fetch; git switch -c <name> origin/main`), never from local `main` or the current branch. Update a behind branch with `git merge origin/main` locally, never GitHub's "Update branch".
- Merge conflict in `CLAUDE.md` or `docs/**`: take main's version, then re-add at most one line if your change moved a rule.
- `gh pr view --json statusCheckRollup` can be stale: trust `mergeStateStatus` and the newest `gh run list` entry.

## Documentation — keep it small
- Bug fixed: add a regression test, and write Symptom / Cause / Fix in 3 lines in the PR body. No per-bug file. Only a NEW recurring bug class gets one line in `docs/bugs/README.md`.
- The test is the memory, so it is not optional: `Fix needs a test` reports a fix PR that changed `*/src` and moved no test (label `no-test-needed` to waive, with the reason in the body).
- Module guide: current rules only (statuses, permissions, locks, required fields, gotchas), at most 300 lines. Edit the line when a rule changes; never append history, dates or measurements. `scripts/check-docs-size.mjs` fails a PR past the limits.
- No handoff documents and no incident essays. Open items live in `tasks/TODO.md`, one line each (what, waiting on whom, since when). A real outage gets one short entry in `docs/LESSONS.md`.
- Don't regenerate or commit `docs/generated/*` unless a check asks for it. Generate locally when you need one (`npm --prefix backend run gen:route-locator`).
- Obsidian wiki: only when the owner asks.

## What this repo is
- Internal ERP: Cloudflare Workers + Hono backend, React/Vite SPA, R2. Data: Supabase Postgres via Hyperdrive. D1 is test-only.
- Desktop and mobile (`frontend/src/mobile`) are one product: one shared logic layer, change both together.

## Production data
- Read-only questions: use the Supabase MCP. Production project `anogrigyjbduyzclzjgn`, staging `minnapsemfzjmtvnnvdd`; `ctbaifabbzghtsrmpirm` is an OLD copy. Check the id. No script and no PR for a one-off question.
- Run a `backend/scripts` tool on production with the one runner: Actions → "Run a backend script on production" (script, plan/apply, CONFIRM, `KEY=VALUE;…`). Do not add a new workflow file per script; a script on the release-discipline grandfather list is refused there until fixed.
- A read-only check, when a script is really needed: exit 0 for every real answer (copy `backend/scripts/check-soak-gate.mjs`).
- Never ask the owner to run SQL. Never accept or print a credential. Never add `SUPABASE_SERVICE_ROLE_KEY` to GitHub Actions.
- AutoCount pull backlog: `?since=YYYY-MM-DD` windows; `?mode=all` dies with HTTP 503.

## Money, stock and data safety — enforced, do not weaken
- Migrations: only `backend/src/db/migrations-pg/` reaches production, applied on every push to main. Pick the number at MERGE time by re-listing the tree. Before merging, dispatch `Staging Migrations` on the branch and cite the green run in the PR. Never edit an applied migration's body. Each carries `-- REVERSAL:` or `IRREVERSIBLE — <why>`; a `DROP VIEW` names the grants to restore. No demo data in migrations; large data separate from schema.
- A `backend/scripts` script that writes to the DB has: plan-by-default `MODE`/`APPLY`, a `CONFIRM` phrase, a re-read on a fresh connection that checks shape (not count), and a `RE-RUN:` header. Copy `backend/scripts/repair-array-shaped-variants.mjs`. Gate: `audit:release-discipline`.
- Company scope: the service-role client bypasses RLS, so the `company_id` predicate is the only boundary, on writes as well as reads. Use `backend/src/scm/lib/companyScope.ts`; `maybeSingle` for by-id. A parent predicate (`so_doc_no`) is not company scope.
- Never `gh pr merge --auto` a PR that carries a migration or an integration batch.
- After merging a `backend/**` change, check the Deploy run: conclusion `failure` with `backend` skipped = the deploy FAILED; `success` with `backend` skipped = nothing to deploy.

## CI
- Required checks: `backend-typecheck`, `frontend`, `company-scope-ratchet`, `completeness-claim`. No approvals; merge queue.
- Don't make `backend-tests (N)` or `backend` required. An assertion that must block a merge goes in the light test project and `MUST_GATE_MERGE` in `backend/tests/classifyTests.test.mjs`.
- Frontend typecheck is `npm --prefix frontend run typecheck` (`tsc -b`). `npx tsc --noEmit` in `frontend/` checks nothing.
- Ratchets only improve: frontend coverage (`coverage-baseline.json`), lint ceilings (`*/eslint-ratchet.json` — never raise; fix, or `// eslint-disable-next-line <rule> -- <reason>`), file size (`scripts/file-size-ceilings.json`; new files at most 2,000 lines). "Oxlint could not run" means stale `node_modules`: `npm ci` in that app.
- A new `workflow_dispatch` workflow is not done until it has run once successfully.
- If a PR body pastes an ```enumeration block, CI re-runs it and fails on any difference.

## Agent guardrails — enforced by tools, not prose
- An owner correction becomes a lint rule (`scripts/eslint/houzs-plugin.mjs`) or a `scripts/check-*.mjs` with a test. Not a new paragraph here.
- Before a PR: `npm run agent-check` (layout, unsolicited markdown, docs size, file size, lint). Skill: `.claude/skills/houzs-checks`.
- No prose comments: `houzs/no-prose-comments` is ratcheted; new files have none. Allowed: `eslint-disable … -- reason`, `@ts-expect-error reason`, JSDoc on exports, `@deprecated`, licence, a comment citing a ticket, PR, `docs/bugs/` or an owner decision, `shortcut:`.
- No timers as fixes: `setTimeout`/`setInterval`/sleep are ratcheted. Poll with react-query `refetchInterval`; await the real promise.
- New `.md` files only in `docs/modules/`, `docs/bugs/README.md`, `tasks/TODO.md`, a README or a skill. Anything else needs the PR label `docs-requested`.
- New root entries or top-level `src/` folders go in `scripts/layout-allowlist.json` and `docs/CODEBASE-MAP.md`.
- Prove runtime behaviour with `.claude/skills/verify-houzs` (`npm run verify:probe -- <url>`); evidence stays in `.verify/`, never committed.
- AutoCount outbox claim/ack/retry change: run `.claude/skills/verify-ac-outbox-claim` (TLA+ model in `formal/`).

## Code conventions
- No emoji anywhere. UI text is English only: `frontend/scripts/check-no-cjk-ui.mjs` fails on Chinese in a frontend string (exceptions in `cjk-ui-allowlist.json`, each with a reason).
- A parameter that decides something is required (`x: T | null`), never optional.
- Drizzle for new backend code (`backend/src/db/schema.ts`, `getDb(env)`); don't mix with raw SQL in one function.
- Modules imported by tests live in `backend/scripts/lib/` with no shebang.
- Permissions are flat strings (`backend/src/services/permissions.ts`); either-verb gates use `requireAnyPermission`.
- Every mutation shows its failure to the user (`frontend/src/vendor/scm/lib/mutation-error.ts`).
- Polling, not WebSockets. URL is state (`useSearchParams`); localStorage only for personal preferences.
- Project visibility is company-only (`requirePageAccess` + company predicate); crew scoping stays.
- Nothing beyond the task.
- The C# AutoCount service compiles locally (`backend/scripts/autocount-service/build-local.ps1`). Compiling is not deploying: the office host swaps via `deploy-on-host.ps1`.
- Test UI changes in the browser before saying done.
- Confirm before destructive operations (force push, dropping tables, deleting branches).

## UI 控件规则（参考 Instagram @ux.amish，已按本项目调整）
Owner 说"加 dropdown"时，先判断该用哪种控件，并用一句话说明原因。先用已有组件，没有才新建。
- 2–4 个固定选项 → Segmented control，全部显示（已有几个 `Segmented`，例如 `pages/scm-v2/reports/reportParts.tsx`；不要再写新版本）
- 5 个以上，或会持续增加（SKU、客户、供应商）→ 可打字搜索的下拉：`SearchableSelect` 或 `SearchCombo`（`vendor/scm/components`）。5–10 个也要能搜索，owner 2026-07-27 决定
- 可选多个 → Multi-select，已选项显示为 chips（选用户：`components/UserMultiSelect`；选供应商：`MultiSupplierPicker`）
- 可自由输入、只需要建议 → Autocomplete
- 行或单据操作 → ⋯ Menu（`components/RowActionsMenu`），Delete 放最后并用红色
- 右键 → Context menu（`lib/rowMenu.ts`），只当辅助，不能是唯一入口
- 搜索全部功能 → Command palette（Ctrl+K / ⌘K），只在 owner 要求时才做，不能取代看得见的按钮；在 `GlobalSearchPalette` 上扩展
- 必做：处理 loading、无结果、加载失败；支持键盘；手机上容易点选
