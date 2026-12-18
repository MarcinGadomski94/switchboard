# Plans: local tests when GitHub Actions can't run — design

Developer request (2026-12-18): "Sometimes I don't have a possibility of running automatic tests in the plan because I run out of actions minutes. Can then the plan switch to local test execution so tasks in the plan can be done?"

## Why
In the agent merge modes (`agents`, `agents-with-holds`) a step is done only when its work is merged into the target and its PR's checks are green or absent (`docs/plans.md` → *Green checks first*). When the account is out of GitHub Actions minutes (or its spending limit / billing blocks Actions), GitHub still creates the checks but fails them at once without running anything. Switchboard reads that as **red checks**: it tells the agent to fix them (`planChecksFailedMessage`, or the CI watcher's failure message with the log), the agent cannot fix billing, the step goes `stopped`, and its dependents wait. The plan stalls until the developer notices.

## Goal
When Actions can't run, a plan keeps delivering: each step's agent runs the repo's tests locally in its worktree and, if they pass, merges on its own (developer ruling: **agents merge on their own local test run**; no developer gate).

## Decisions (developer)
1. Agents merge on their own local test run (no "ready to merge" gate for the developer).
2. Approach: **automatic detection plus a switch on the plan** (chosen over switch-only and detection-only).
3. Branch protection that requires the checks: the agent merges with `gh pr merge --admin` after its local tests pass (chosen over a Needs-you item and stopping the step).

## Behaviour
- **Plan setting `tests`: `actions` (default) | `local`.** Stored per plan (`plans.db` migration 10, a new column; plans made before read `actions`). Changed by the developer (a switch on the plan page; `PUT /api/plans/{id}/tests`, also through a paired computer like the plan's other settings) or by Switchboard's detection (below). Shown on the plan page: **Tests: GitHub Actions** / **Tests: local (Actions unavailable)** with when and why it switched ("switched by Switchboard: <check> was not started (billing / spending limit), <time>" or "set by you").
- **Detection.** When a running step's PR has red checks and **every** failed check failed because its job never started for a billing / spending-limit reason, Switchboard does **not** send the "checks failed, fix them" message (neither Plans' own nor the CI watcher's for that PR). Instead it switches the plan to `local` (once; a plan already `local` stays) and sends that step's session the local-test message (below). A check that really failed (a job that ran and failed) keeps today's behaviour, also in a `local` plan.
  - The signal (builder confirms against real gh output and records it in `docs/ci.md`): the failed check run's annotation / job message says the job was not started because of account payments / spending limit / billing (GitHub's text: "The job was not started because recent account payments have failed or your spending limit needs to be increased"), read through gh (e.g. the check run's annotations, or `gh run view <run> --json jobs`: a failed job with no steps). Match the reason, not one exact sentence.
  - Read only for failed checks of plan steps' PRs, once per head (cached with the PR watcher's state), never on every poll.
- **A step in a `local` plan.**
  - Its brief (new steps, and the message to steps already running when the plan switches) says: "GitHub Actions can't run for this repository right now (out of minutes / billing). Before merging, run the repository's tests locally in your worktree: the same commands its CI runs (read the workflow files under `.github/workflows/`, and the repo's AGENTS.md / README). Merge only if they pass. In the PR (a comment) and in your final message, write the commands you ran and their result."
  - **Done** when its work is merged into the target and its todo is done; red checks whose jobs were **not started** (billing) count as absent. Red checks from jobs that ran still block, as today.
  - The agent merges the PR itself (`gh pr merge`), as in agent modes today. If the repo's branch protection requires the checks and refuses the merge, the agent merges with `gh pr merge --admin` once its local tests passed (developer ruling 3), and says so in the PR comment. If `--admin` is refused too (the account is not a repo admin), the agent reports it in its final message and the step stops with that reason ("<repo> requires checks to merge and Actions can't run; the admin merge was refused").
- **Switching back.** The developer switches the plan back to `actions` (the switch). Switchboard does not switch back on its own (minutes returning is not observable without running a job). Steps started while `local` keep their brief; new steps get the normal one.
- **Head dev.** A plan's head dev gets the switch as a step event ("Tests switched to local: Actions can't run (billing)").
- **Jira lane / modes.** `developer` mode: unchanged (the developer merges); the brief still tells the agent to run the tests locally when the plan is `local`. `none` mode: no checks are read; the setting only changes the brief.

## Calls made after the builder check (assistant's, not the developer's)
- **Checks that are still running.** In a `local` plan the agent still waits for checks that are running (or queued) and merges only once none is pending and its local run passed; the done rule keeps pending checks blocking. Only checks that were *not started* (billing) count as absent. Keeps the first anti-goal when Actions do run.
- **After the developer switches back.** Detection may switch the plan to `local` again when a new step's checks again fail as not started; "once" means a plan already `local` is not switched (or announced) again. The plan page shows the newest switch and its reason. Rationale: the developer asked for steps to keep getting done; a fresh billing failure is fresh evidence.
- **The CI watcher for a billing-failed head.** For that head the watcher sends no fix message, raises no `ci-failing` Inbox item and counts no attempt; the PR chip shows "Actions not started" instead of "CI failed". The classification lives with the watcher's per-head state (one gh read per head) and Plans reads it from there.
- **Steps already stuck when the plan switches.** Switching (by detection or by the developer) sends the local-test message to every step of the plan that is waiting on checks or `stopped` after a checks-failed message, resuming idle sessions the way a plan step message does today. A session that is gone is left as is (the developer restarts the step).

## Non-goals
- Switchboard itself running the tests or verifying the agent's claim (developer ruling: trust the agent's local run).
- Detecting minutes running low before they run out.
- Self-hosted runners or other CI providers.

## Anti-goals
- Merging work whose tests really failed on CI because the plan is `local` (a check that ran and failed still blocks).
- Switching a plan to `local` on any red check that is not a billing / not-started failure.

## Approaches considered
1. **Automatic detection + plan switch (chosen).** Hands-off; the switch covers what detection misses and lets the developer go local ahead of time.
2. Switch only: simpler, but steps stall until the developer notices.
3. Detection only: hands-off, but no way to go local ahead of time or switch back.

## Left to the builder
- The exact gh call and matching for "not started for billing" (verify with a real failed run's JSON shape; fake-gh gains the fields the tests need: `tools/fake-gh`).
- Where the setting lives in the plan's REST shape (`Plan.tests`, `Plan.testsSwitchedAt`, `Plan.testsReason`), the switch's place on the v2 plan page, the classic plan page (show it read-only if the switch is v2 only).
- A D-number (D199) in `docs/decisions.md`; `docs/plans.md` (*Green checks first*, *Red checks go back to the session*), `docs/ci.md`; a What's-new entry (`src/core/tutorial.ts`, anchor on the switch).
- Tests: core (brief text per setting, the done rule with not-started checks), the scheduler (a billing-failed PR switches the plan once, sends the local-test message, not the fix message; a real failure still sends the fix message; done when merged with not-started checks), the route, migration 10, the head dev event.
