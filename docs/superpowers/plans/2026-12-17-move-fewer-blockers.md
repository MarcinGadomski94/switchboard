# Move dialog: fewer blockers, fewer wrong repos — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A move ticks only the repos the agent edited by default, and a repo with a target-side problem is left out with its reason instead of blocking the whole move.

**Architecture:** Two new default exclusions join the existing `excludeRepos` / `effectiveExclusions` machinery: read-only repos (from `SourceRepo.found` / `evidence`) and blocked repos (from the target plan's `RepoResolution.action === 'blocked'`). A new request field `includeRepos` (source paths the developer ticked again) overrides both defaults. `TakeoverRunner.preview` and `start` apply the same rules, so the dialog, Try again and the Team move agree. The preview reports what it left out and why (`autoExcluded`); the dialog shows those rows unticked with the reason.

**Tech Stack:** Node 24 TypeScript (type stripping), Fastify, React (v2 UI), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-move-fewer-blockers-design.md`

## Global Constraints
- Erasable TypeScript only (no `enum`, `namespace`, parameter properties); strict.
- Additive wire changes only: an older Switchboard on either side must still work (absent `includeRepos` / `autoExcluded` = today's behavior on that side).
- Do not change the D158 conversation-only path, the outside-repo defaults (`placement.outsideCarry`) or the capture/apply/rollback steps.
- Decision number: **D198** in `docs/decisions.md`; `docs/peers.md` → *A complete move (D152)* updated; What's-new entry in `WHATS_NEW` (`src/core/tutorial.ts`) with a `data-tour` anchor on the carry list; add `'D198'` to the tutorial test's decision list.
- Tests use fake CLIs / temp repos / two loopback test servers only.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. **A repo the developer ticks again after it was auto-unticked:** the blocker must come back (preview not ok, run stops at checks), not be silently ignored. Test in Task 2.
2. **Every repo blocked:** the move must block with each repo's reason, not with only "every repo is left out". Test in Task 1 (`leftOutProblem`) and Task 2.
3. **A worktree row and its main checkout share one resolution key:** blocking one key must leave out every source row with that key, never only one of them. Test in Task 1.
4. **An older source without `found` / `evidence`:** nothing is defaulted out (it stays ticked). Test in Task 1.
5. **Preview and run disagree:** `start` must compute the same exclusions as `preview` for the same request (Try again and Team move send no UI state). Test in Task 2 (run with no `excludeRepos` and one unreachable remote succeeds).

---

### Task 1: Core rules for default and blocked exclusions

**Files:**
- Modify: `src/core/outside-repos.ts` (next to `effectiveExclusions`)
- Modify: `src/core/workspace-move.ts` (`includeReposOf` beside `excludeReposOf`, same caps `EXCLUDE_REPOS_MAX`)
- Modify: `src/core/takeover.ts` (`TakeoverPreview.autoExcluded`)
- Test: `tests/core/outside-repos.test.ts`, `tests/core/workspace-move.test.ts`

**Interfaces:**
- Produces:
  - `export interface AutoExcluded { readonly path: string; readonly reason: string; readonly kind: 'read-only' | 'blocked' }` in `src/core/takeover.ts`
  - `TakeoverPreview.autoExcluded?: readonly AutoExcluded[]` (additive; doc comment says absent from an older Switchboard)
  - `export function readOnlyExclusions(repos: readonly SourceRepo[], include: readonly string[] | undefined): AutoExcluded[]` — a non-outside repo whose `found` is `'read'` or `'commands'` and whose `evidence` lacks `'edited'`, path not in `include`; reason `"only read here"` (found `read`) / `"only ran commands here"` (found `commands`).
  - `export function blockedExclusions(repos: readonly SourceRepo[], resolutions: readonly RepoResolution[], include: readonly string[] | undefined): AutoExcluded[]` — for each resolution with `action === 'blocked'`, every source repo with that `key` whose path is not in `include`; reason = `resolution.reason ?? resolution.summary`.
  - `export function leftOutProblem(sourceRepoCount: number, carriedCount: number, auto: readonly AutoExcluded[]): string[]` — `[]` unless `sourceRepoCount > 0 && carriedCount === 0`; then one line: `every repo is left out: tick at least one to carry` followed, when `auto` has `blocked` entries, by `` ` (${name or path}: ${reason}; …)` `` — replaces the private `excludedProblem` in `runner.ts`.
  - `export function includeReposOf(value: unknown): string[] | undefined | null` (same contract as `excludeReposOf`).

- [ ] **Step 1: Write failing tests** in `tests/core/outside-repos.test.ts`:
  - `readOnlyExclusions` leaves out `found: 'read'` and `found: 'commands'` repos without `'edited'` evidence; keeps `found: 'edited' | 'cwd' | 'worktree' | 'solution' | 'extra'`; keeps a `read` repo with evidence `['edited','read']`; keeps a repo with no `found` (older source); keeps one whose path is in `include`; ignores `outside: true` repos.
  - `blockedExclusions` with a resolution `{ key: 'api', action: 'blocked', reason: "PC can't reach api's remote" }` and two source rows with key `api` (main + worktree) returns both paths with that reason; a path in `include` is not returned; `action: 'use' | 'clone'` returns nothing.
  - `leftOutProblem(2, 0, [blocked api])` contains `every repo is left out` and `can't reach api's remote`; `leftOutProblem(2, 1, …)` is `[]`; `leftOutProblem(0, 0, [])` is `[]`.
  - In `tests/core/workspace-move.test.ts`: `includeReposOf(['a'])` → `['a']`, `includeReposOf(undefined)` → `undefined`, `includeReposOf(3)` → `null`.
- [ ] **Step 2:** `npx vitest run tests/core/outside-repos.test.ts tests/core/workspace-move.test.ts` — FAIL (not exported).
- [ ] **Step 3:** Implement the four functions and the type.
- [ ] **Step 4:** Same command — PASS. `npm run typecheck` green.
- [ ] **Step 5:** Commit `Moves: rules for leaving out read-only and blocked repos (D198 core)`.

### Task 2: Runner, routes and Team move apply the rules

**Files:**
- Modify: `src/server/takeover/runner.ts` (`TakeoverRequest.includeRepos`, `preview`, `start`, remove `excludedProblem`)
- Modify: `src/server/api/takeover.ts:86` (parse `includeRepos`, 422 `includeRepos must be a list of repo paths`)
- Modify: `src/server/team/service.ts` `moveTargetOf` (same field, passed through)
- Test: `tests/server/takeover/` — new `tests/server/takeover/fewer-blockers.test.ts` using the existing two-process helpers of the takeover tests (copy the setup of `tests/server/takeover/remote-check-flow.test.ts`, which already makes a remote unreachable from the target, and `complete-move.test.ts` for a workspace session with several repos)

**Interfaces:**
- Consumes: Task 1's `readOnlyExclusions`, `blockedExclusions`, `leftOutProblem`, `includeReposOf`, `AutoExcluded`.
- Produces: `TakeoverRequest.includeRepos?: readonly string[]`; `TakeoverPreview.autoExcluded` filled by `preview`.

Flow for both `preview` and `start` (not conversation-only):
1. `readOnly = readOnlyExclusions(source.repos, request.includeRepos)`.
2. Exclusions = `effectiveExclusions(...)` ∪ `readOnly` paths, minus `request.includeRepos` (an include never overrides an explicit `excludeRepos`; explicit exclude wins).
3. Plan the target. `blocked = blockedExclusions(carried.repos, plan.repos, request.includeRepos)`. If non-empty: add their paths to the exclusions and plan **once more** (`start` passes the same `opId`-less plan for the re-plan, then the real `opId` plan is the second one — keep `opId` on the final plan only).
4. Blockers: `source.blockers`, the final `plan.blockers`, `leftOutProblem(source.repos.length, carried.repos.length, [...readOnly, ...blocked])` (replaces `excludedProblem`; in `start` it is thrown as today's 409 `blocked`).
5. Preview returns `excluded` (as today, now including the auto ones) and `autoExcluded: [...readOnly, ...blocked]`.

- [ ] **Step 1: Write failing tests** in `fewer-blockers.test.ts` (two test servers, a workspace session with two repos A and B, bare remotes):
  - `a repo whose remote the target cannot read is left out and the move succeeds`: break B's remote URL on the target side (point the source's B remote at a non-existent bare path so `ls-remote` fails there); preview `ok === true`, `autoExcluded` has B's path with `kind: 'blocked'` and a reason containing `can't reach`; `POST /api/takeover` with **no** `excludeRepos` finishes `done`, A is restored on the target, B is not.
  - `ticking the blocked repo again brings the blocker back`: same setup, preview with `includeRepos: [B path]` → `ok === false`, a blocker containing `can't reach`.
  - `a repo the agent only read is unticked by default`: a session whose history only reads files in B (the fake-claude transcript the D152 works-in tests use); preview `autoExcluded` has B with `kind: 'read-only'`, `excluded` contains B; with `includeRepos: [B]` it is planned.
  - `every repo blocked blocks with the reasons`: both remotes unreachable → preview `ok === false`, blocker contains `every repo is left out` and `can't reach`.
- [ ] **Step 2:** `SWITCHBOARD_TEST_SECRET_STORE=memory npx vitest run tests/server/takeover/fewer-blockers.test.ts` — FAIL.
- [ ] **Step 3:** Implement the flow above in `runner.ts`; parse and pass `includeRepos` in `api/takeover.ts` and `team/service.ts` `moveTargetOf`.
- [ ] **Step 4:** The new file passes; `SWITCHBOARD_TEST_SECRET_STORE=memory npx vitest run tests/server/takeover tests/server/team` shows no new failures versus master (compare `×` lines; `restores each repo…` fails on master already on Windows). Fix existing tests whose expectations assumed a blocked repo stops the preview: they now expect it in `autoExcluded` unless they pass `includeRepos`.
- [ ] **Step 5:** Commit `Moves: a repo with a problem on the target is left out with its reason instead of blocking; only edited repos are carried by default (D198)`.

### Task 3: Dialog shows the defaults and lets the developer tick them again

**Files:**
- Modify: `src/web/takeover/complete-move.ts` (`MoveChoice.includeRepos`, `choiceBody`, `withRepoCarried`, `CarryRow`, `carryRows`)
- Modify: `src/web/v2/agent/MovePlan.tsx:420-450` (the carry list: the reason under an unticked row; `data-tour="move-carry"` on the list)
- Test: `tests/web/complete-move.test.ts`

**Interfaces:**
- Consumes: `TakeoverPreview.autoExcluded` (Task 1/2).
- Produces:
  - `MoveChoice.includeRepos?: readonly string[]`, sent by `choiceBody` when non-empty.
  - `withRepoCarried(choice, path, on, preview?)`: `on` removes `path` from `excludeRepos` and, when `preview.autoExcluded` names it, adds it to `includeRepos`; `!on` adds to `excludeRepos` and removes from `includeRepos`.
  - `CarryRow.note: string | null` — `"Only read here — tick to carry"`, `"Only ran commands here — tick to carry"`, or `"Can't carry: <reason>"` for an auto-excluded row the developer has not ticked; `null` otherwise. `carried` = not in `excludeRepos` and (not auto-excluded or in `includeRepos`).

- [ ] **Step 1: Write failing tests** in `tests/web/complete-move.test.ts`: `carryRows` with a preview whose `autoExcluded` has a `blocked` B → row B `carried: false`, `note` starts `Can't carry:`; after `withRepoCarried(choice, B, true, preview)` → `choice.includeRepos` is `[B]`, row B `carried: true`, `note: null`; `choiceBody` sends `includeRepos`; unticking again clears `includeRepos`. A `read-only` row gets `Only read here — tick to carry`.
- [ ] **Step 2:** `npx vitest run tests/web/complete-move.test.ts` — FAIL.
- [ ] **Step 3:** Implement; update the `withRepoCarried` callers (`MovePlan.tsx:446`, `complete-move.ts:533`) to pass the preview; render `row.note` as the row's secondary text in the existing muted style.
- [ ] **Step 4:** Test passes; `npm run typecheck` and `npm run lint` green.
- [ ] **Step 5:** Commit `Moves: the dialog shows why a repo is left out and lets you tick it again (D198)`.

### Task 4: Docs, decision, What's new

**Files:**
- Modify: `docs/decisions.md` (D198: the developer's report 2026-12-17 "too many requirements, blocked all the time; wrong files because agents accessed a workspace they shouldn't", ruling: only edited repos by default; a repo-level problem unticks that repo; still-blocking list from the spec)
- Modify: `docs/peers.md` → *A complete move (D152)* → *Repos to carry* (replace "all ticked by default"), and the D153/D157 sections (a dirty or diverged target checkout now unticks the repo; ticking it again shows the stash / overwrite confirmation)
- Modify: `src/core/tutorial.ts` (`WHATS_NEW` entry `move-fewer-blockers`, anchor `move-carry`), `tests/server/tutorial/tutorial.test.ts` (`'D198'`)
- Modify: `docs/handoff/contracts/local-api.md` (`includeRepos` on preview/start/team move; `autoExcluded` on the preview)

- [ ] **Step 1:** Write the docs and the What's-new entry.
- [ ] **Step 2:** `npm run typecheck && npm run lint && SWITCHBOARD_TEST_SECRET_STORE=memory npx vitest run tests/server/tutorial tests/core tests/web` — green.
- [ ] **Step 3:** Commit `Moves: D198 docs and What's new`.
