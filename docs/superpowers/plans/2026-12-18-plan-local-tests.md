# Plans: local tests when GitHub Actions can't run — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When GitHub Actions can't run (billing / spending limit), a plan switches to local tests: step agents run the repo's CI commands locally and merge on their own run; the developer can also flip the switch.

**Architecture:** The shared PR watcher (`src/server/ci/watcher.ts`) classifies a red head whose every failing check is an Actions job "not started" for billing (one gh annotations read per head, cached) and reports it as a new checks state `not-started`. The watcher sends no fix message for it; Plans treats it as absent checks, switches the plan's new `tests` setting to `local` and tells running steps. The brief and the switch message carry the local-test rule (including `gh pr merge --admin` when protection refuses).

**Tech Stack:** Node 24 TypeScript (type stripping), Fastify, node:sqlite, React v2 UI, Vitest, `tools/fake-gh`.

**Spec:** `docs/superpowers/specs/2026-12-18-plan-local-tests-design.md`

## Global Constraints

- Node ≥ 24, TypeScript strict, erasable syntax only (no `enum`, `namespace`, parameter properties).
- Child processes: `spawn` with args arrays via the existing `runCommand` helpers; never a shell string.
- Never edit shipped migrations: plans.db gets **migration 10** (`plan_tests`).
- Tests never call real `gh`/network: `tools/fake-gh` only.
- Match the billing reason, not one sentence: GitHub's text is "The job was not started because recent account payments have failed or your spending limit needs to be increased".
- A check that ran and failed still blocks, also in a `local` plan; pending (running/queued) checks still block.
- Detection may switch a plan to `local` again after the developer switched back; a plan already `local` is not switched or announced again.
- Only the developer switches back to `actions`; switching back sends nothing to running steps.
- Additive API fields (older paired machines omit them): `Plan.tests?`, `Plan.testsSwitchedAt?`, `Plan.testsReason?`.
- Every new user-facing feature adds a What's-new entry (`WHATS_NEW`, `src/core/tutorial.ts`) and `tests/web/v2-tour.test.ts`'s id list.
- Public repo: no company names, real ticket keys or personal data.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A PR with one billing-not-started check **and** one check that ran and failed → stays `red` (fix message sent, plan not switched).
2. A PR with billing-not-started checks while another check is still running → `pending` (no switch yet, no merge).
3. The annotations read fails (gh offline / 404) → reading stays `red`, nothing cached, nothing switched; the next poll tries again.
4. A failing check that is not an Actions job (StatusContext, no job id in its URL) → never classified as not-started.
5. A plan already `local` gets another not-started head → no second switch, no repeated message, its `testsSwitchedAt` unchanged.

---

### Task 1: The `not-started` checks state and its classifier (core)

**Files:**
- Modify: `src/core/ci.ts` (`PrChecksState`, `PrReading`, `parsePrReading`, `ciChip`, new helpers)
- Test: `tests/core/ci.test.ts` (create if missing; follow `tests/core/*.test.ts` style)

**Interfaces:**
- Produces:
  - `type PrChecksState = 'pending' | 'green' | 'red' | 'none' | 'not-started'` (doc: every failed check is an Actions job GitHub never started for billing / spending limit; counts as absent for merging, but the PR is not green).
  - `PrReading.running: readonly string[]` — names of pending entries (filled by `parsePrReading`).
  - `const ACTIONS_NOT_STARTED = /spending limit|account payments|billing/i`
  - `function isNotStartedAnnotation(messages: readonly string[]): boolean` — true when any message matches.
  - `function notStartedReading(pr: PrReading): PrReading` — `checks` becomes `{ state: 'pending', summary: 'running: …', sha }` when `pr.running` is non-empty, else `{ state: 'not-started', summary: 'not started: <failing names, joined ", ">', sha }`; `failing` kept.
  - `CiChipState` gains `'not-started'`; `ciChip` label `PR #<n> · Actions not started` (ranked after failed, before running).

- [ ] **Step 1: Failing tests**: `parsePrReading` fills `running` from QUEUED/IN_PROGRESS entries; `notStartedReading` gives `not-started` with summary `not started: test, lint` for failing `[test, lint]` and no running; gives `pending` when `running: ['build']`; `isNotStartedAnnotation(['The job was not started because recent account payments have failed or your spending limit needs to be increased.'])` → true, `(['Process completed with exit code 1.'])` → false, `([])` → false; `ciChip` of one open PR with `checks: 'not-started'` → `{ state: 'not-started', label: 'PR #7 · Actions not started' }`.
- [ ] **Step 2:** `npx vitest run tests/core/ci.test.ts` → FAIL.
- [ ] **Step 3:** Implement in `src/core/ci.ts`. Run `npm run typecheck` and fix every exhaustive switch / `Record<PrChecksState, …>` the new state breaks (web chip styles: treat like amber/warn; `src/web/plans/model.ts:413` shows `checks ⏸ not started`).
- [ ] **Step 4:** Tests PASS; typecheck green.
- [ ] **Step 5:** Commit `CI: a not-started checks state for Actions jobs GitHub never started (billing)`.

### Task 2: The watcher classifies once per head and stays quiet for it

**Files:**
- Modify: `src/server/ci/gh.ts` (port + real impl), `src/server/ci/watcher.ts`, `tools/fake-gh/main.ts`
- Test: `tests/server/ci/watcher.test.ts`

**Interfaces:**
- Consumes: Task 1's `notStartedReading`, `isNotStartedAnnotation`, `PrReading.failing[].jobId`.
- Produces:
  - `CiGhPort.checkAnnotations(cwd: string, checkRunId: string, owner?: GhOwner): Promise<string[] | null>` — real: `gh api repos/{owner}/{repo}/check-runs/<id>/annotations` (JSON array; answer each entry's `message`); `null` on any failure.
  - `PrWatcher` private `#classify(cwd, pr, owner): Promise<PrReading>` used by both `read()` and `#check()`: only when `pr.checks.state === 'red'`, `pr.headRefOid !== null`, `pr.failing.length > 0` and every failing check has a `jobId`; reads annotations of each failing job; all match → `notStartedReading(pr)`. Cache key `${headRefOid}\0${failing names}` → boolean, only when every read succeeded; cap the map at 500 entries (drop oldest).
  - In `#check`: `not-started` → no `#onRed`, close `ci-failing` and `ci-ready` notices (outcome `'not-started'`), stored `checks: 'not-started'`, poll at the idle interval, no attempt counted.
- fake-gh: `gh api repos/{owner}/{repo}/check-runs/<id>/annotations` → contents of `<FAKE_GH_ANNOTATIONS>/<id>.json`, else `[]`; `FAKE_GH_FAIL` fails it like other calls. Document it in the header comment.

- [ ] **Step 1: Failing tests** (fake `CiGhPort` as the file already does):
  - `a red head whose every failing job was not started (billing) sends nothing and raises nothing` — stored row `checks === 'not-started'`, `attempts === 0`, `send` not called, no `ci-failing` notice.
  - `annotations are read once per head` — two `check()` calls, `checkAnnotations` called once per failing job.
  - `a not-started job next to a job that ran and failed stays red` — fix message sent once.
  - `a failed annotations read leaves it red and is tried again` — first read `null` → red + fix message; nothing cached.
  - `a StatusContext failure is never not-started` — failing without `jobId`, `checkAnnotations` never called.
  - `read() answers not-started to Plans` — `watcher.read(...)` result `pr.checks.state === 'not-started'`.
- [ ] **Step 2:** `npx vitest run tests/server/ci/watcher.test.ts` → the new tests FAIL.
- [ ] **Step 3:** Implement as in Interfaces; the existing `CiGh` fakes in other tests gain `checkAnnotations: async () => []` (typecheck finds them).
- [ ] **Step 4:** Watcher tests PASS; `npm run typecheck` green.
- [ ] **Step 5:** Commit `CI: a head whose Actions jobs were never started (billing) gets no fix message, no Inbox item, no attempt`.

### Task 3: The plan's `tests` setting (storage, model, route)

**Files:**
- Modify: `src/server/plans/db.ts` (migration 10), `src/server/plans/repo.ts` (plan record/patch columns), `src/core/plans.ts` (`Plan` fields, `planStatusText` line), `src/server/plans/service.ts` (`setTests`, view), `src/server/plans/routes.ts`, `src/web/plans/api.ts`
- Test: `tests/server/plans/migration.test.ts`, `tests/server/plans/scheduler.test.ts` (or the file where `setMode` route tests live: `integration.test.ts`)

**Interfaces:**
- Produces:
  - Migration 10 `plan_tests`: `ALTER TABLE plans ADD COLUMN tests TEXT NOT NULL DEFAULT 'actions' CHECK (tests IN ('actions', 'local'));` plus `tests_switched_at TEXT`, `tests_reason TEXT`.
  - `type PlanTests = 'actions' | 'local'`; `Plan.tests?: PlanTests`, `Plan.testsSwitchedAt?: string | null`, `Plan.testsReason?: string | null` (`null` reason = set by the developer).
  - `PlansService.setTests(planId: string, body: unknown): Promise<Plan>` — body `{ tests: 'actions' | 'local' }`; 400 `invalid` otherwise; 409 `finished` for done/cancelled; stores `tests`, `testsSwitchedAt = now`, `testsReason = null`; unchanged value → no write. Switching **to local** calls Task 4's `#tellLocalTests(plan, null)`.
  - `PUT /api/plans/:id/tests` → `plans.setTests`. Web api: `setTests(id, tests)`.
  - `planStatusText` head line gains ` · tests: local` when `tests === 'local'`.
- Remote (paired machine) plans: not forwarded, like the merge-mode select (spec said "like the plan's other settings"; those are local-only, so this matches them).

- [ ] **Step 1: Failing tests**: migration 10 on a v9 file leaves existing plans `tests = 'actions'`, rejects `'other'`; `PUT /api/plans/:id/tests {tests:'local'}` → 200, `plan.tests === 'local'`, `testsReason === null`, `testsSwitchedAt` set; `{tests:'x'}` → 400; on a cancelled plan → 409.
- [ ] **Step 2:** Run them → FAIL.
- [ ] **Step 3:** Implement (follow how `maxConcurrency` / `mergeMode` columns flow through `repo.ts` and the view).
- [ ] **Step 4:** PASS; typecheck green.
- [ ] **Step 5:** Commit `Plans: a tests setting per plan (GitHub Actions or local), migration 10`.

### Task 4: Local-test briefs, detection and the switch message (scheduler)

**Files:**
- Modify: `src/core/plans.ts` (`planMergeRule`, `planItemBrief`, new messages), `src/server/plans/service.ts` (brief at ~2797, `#refresh` agent branch ~2897–2923, `#tellLocalTests`), `src/server/plans/head-dev.ts` (`planEvent`)
- Test: `tests/core/plans.test.ts`, `tests/server/plans/scheduler.test.ts`, `tests/server/plans/head-dev.test.ts`

**Interfaces:**
- Consumes: Task 1's `'not-started'`; Task 3's `Plan.tests` / record fields.
- Produces:
  - `planMergeRule(input: { targetBranch; branch; developerMerges; localTests?: boolean })`. With `localTests` (exact copy):
    - agents: `GitHub Actions can't run for this repository right now (out of minutes or billing). Before merging, run the repository's tests locally in your worktree: the same commands its CI runs (read the workflow files under .github/workflows/, and the repository's AGENTS.md and README). Checks that are still running on the pull request: wait for them, and fix any that ran and failed. Merge the pull request into ${targetBranch} yourself (gh pr merge) only if your local run passed; if branch protection refuses the merge because checks are required, merge with gh pr merge --admin and say so; if that is refused too, do not mark the todo done and say why in your final message (the step then stops for the developer). In a pull request comment and in your final message, write the commands you ran and their result. Never merge into any branch other than ${targetBranch}. If the repository has no remote or gh is not available, merge ${branch} into ${targetBranch} locally instead.`
    - developer: `GitHub Actions can't run for this repository right now (out of minutes or billing). Before you mark the todo done, run the repository's tests locally in your worktree (the commands its CI runs: .github/workflows/, AGENTS.md, README) and write the commands and their result in a pull request comment and your final message. ` + today's developer line.
  - `PlanItemBriefInput.localTests?: boolean`; in a `none` plan it adds the line `Run the repository's tests locally before you mark the todo done (GitHub Actions can't run for it right now) and write the commands and their result in your final message.`
  - `planLocalTestsMessage(input: { reason: string | null; targetBranch: string | null; branch: string; developerMerges: boolean }): string` — `Switchboard switched this plan to local tests${reason ? ` (${reason})` : ' (the developer switched it)'}. ` + the local rule (or the `none` line when `targetBranch` is null).
  - `PLAN_TESTS_NOT_STARTED_REASON(names: string): string` → `GitHub Actions did not start ${names} (billing or spending limit)`.
  - Service `#tellLocalTests(plan: PlanRecord, reason: string | null)`: every item `state === 'running'` with `runSessionId` whose session exists and is not closed gets `planLocalTestsMessage` via `#env.send` (errors → `#onError`), and is marked dirty; `#host`/`activity(planId, 'Tests switched to local: …')`; head dev `planEvent(plan, text)`.
  - `HeadDevService.planEvent(plan: PlanRecord, text: string): Promise<void>` — same gating as `stepEvents` (running/paused, routing on, session open), sends `text` prefixed `Plan "${title}" [${id}]: `.
  - Scheduler agent branch: a PR with `checks.state === 'not-started'` is neither red nor pending (done when merged, as absent checks); when the plan's `tests === 'actions'`, the plan is updated to `tests: 'local'`, `testsSwitchedAt: now`, `testsReason: PLAN_TESTS_NOT_STARTED_REASON(summary names)`, then `#tellLocalTests` and `#publish`. A plan already `local` → nothing sent. Developer branch: `not-started` counts as green for `greenPrs`, and also triggers the switch.
  - New run briefs pass `localTests: plan.tests === 'local'`.

- [ ] **Step 1: Failing core tests** (`tests/core/plans.test.ts`): brief with `localTests` in agents mode contains `.github/workflows/`, `gh pr merge --admin`, `only if your local run passed`, and not `Once its checks are green`; developer mode contains `run the repository's tests locally` and `Do not merge it yourself`; `none` plan contains the none line; without `localTests` the brief is byte-identical to today's (snapshot the existing string); `planLocalTestsMessage({reason:null,…})` contains `the developer switched it`.
- [ ] **Step 2: Failing scheduler tests** (`scheduler.test.ts`, fake-gh with `statusCheckRollup` + `FAKE_GH_ANNOTATIONS`):
  - `a step whose checks were not started switches the plan to local and tells its session` — plan `tests === 'local'`, `testsReason` contains `billing`; the session got a message containing `switched this plan to local tests`; no message containing `Fix them and push again`.
  - `a merged step with not-started checks is done`.
  - `a check that ran and failed still sends the fix message and keeps the plan on actions`.
  - `a plan already local is not switched again` — `testsSwitchedAt` unchanged, one switch message total.
  - `after the developer switches back, a new not-started head switches it again`.
  - `a step started while local gets the local brief`; `switching to local by the developer tells running steps`; `switching back to actions sends nothing`.
  - head dev (`head-dev.test.ts`): `the head dev hears the tests switch` (routing on) and not when routing is off.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** `npx vitest run tests/core/plans.test.ts tests/server/plans` PASS; typecheck green.
- [ ] **Step 6:** Commit `Plans: steps run the tests locally and merge on their own run when Actions can't start (D199)`.

### Task 5: The switch on the plan page, docs, decision and What's new

**Files:**
- Modify: `src/web/v2/projects/ProjectPage.tsx` (+ its words file `PROJECT_WORDS`), `src/web/plans/PlanPage.tsx` (classic: read-only chip), `src/core/tutorial.ts`, `tests/web/v2-tour.test.ts`, `docs/decisions.md` (D199), `docs/plans.md`, `docs/ci.md`
- Test: the v2 project page test file next to existing `v2-project-mode` tests (find with `grep -r v2-project-mode tests/web`)

**Interfaces:**
- Consumes: Task 3's `setTests`, `Plan.tests/testsSwitchedAt/testsReason`.
- Produces:
  - v2 header: label `Tests:` + `Select` `data-testid="v2-project-tests"` wrapped in `<span data-tour="v2-project-tests">`, options `actions` → `GitHub Actions`, `local` → `Local (agents run them)`; disabled like the mode select (`finished || blocked !== null`; remote plans disabled). Shown only when the plan has a target branch or is `local`.
  - A note row `data-testid="v2-project-tests-note"` when `tests === 'local'`: `Tests run locally: ${testsReason ?? 'set by you'}, ${relative time of testsSwitchedAt}. Agents merge on their own test run; switch back once Actions can run.`
  - Classic page: chip `data-testid="plan-tests-chip"` reading `tests: local` (read-only).
  - What's new id `plan-local-tests`, version constant `V2_5_35 = '2.5.35'`, anchor `v2-project-tests`; add the id to `tests/web/v2-tour.test.ts`.
  - D199 in `docs/decisions.md` (developer rulings 1–3 of the spec, plus "Decided while building": the `not-started` state, annotations read per head, remote plans not forwarded). `docs/plans.md`: *Green checks first* and *Red checks go back to the session* gain the local-tests paragraph; `docs/ci.md`: the not-started classification and the gh call.

- [ ] **Step 1: Failing UI tests**: the select shows `GitHub Actions` for a plan without `tests`; choosing `Local` calls `PUT /api/plans/<id>/tests` with `{tests:'local'}`; a `local` plan with `testsReason: 'GitHub Actions did not start test (billing or spending limit)'` shows the note with that reason; the tour test lists `plan-local-tests`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement UI, tour entry and docs.
- [ ] **Step 4:** `npm run typecheck`, `npm run lint`, `npm test` (with `SWITCHBOARD_TEST_SECRET_STORE=memory`): no new failures against master's known Windows-only list.
- [ ] **Step 5:** Commit `Plans: a Tests switch on the plan page, D199, docs and What's new`.
