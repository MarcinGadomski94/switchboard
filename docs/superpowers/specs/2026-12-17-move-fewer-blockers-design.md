# Move dialog: fewer blockers, fewer wrong repos — design (short)

Approved by the developer 2026-12-17.

## Why
Moving an agent to a paired computer (D65 / D110 / D152) blocks too often, and it ticks repos the agent only wandered into (an agent that accidentally read another workspace drags that workspace into the move).

## Goals
1. **Only edited repos ticked by default.** In the agent's Move dialog (and the Team / crew move, which share `MovePlan`), a repo found only by *read* or *commands* evidence (`worksInFound`) is listed **unticked**, marked "only read". Repos with edit, cwd or worktree evidence stay ticked.
2. **A repo-level problem unticks that repo instead of blocking the move.** Every repo whose target resolution is `blocked` (`planBlockers`: unreachable remote, a live worktree or non-empty folder in the way, a diverged branch, no saved folder holding it, uncommitted changes the developer did not confirm to stash, …) is unticked with its reason shown ("can't carry: <reason>"); the move goes ahead without it. Ticking it again brings the blocker back (nothing is forced).

## Still blockers
The agent is closed / already moved / being moved / switching / in a terminal; the CLI cannot run on the target; the target already has the conversation; a file over 2 GB; older-target / Everyone rules; and **no repo left to carry** for an agent whose session needs repos (every repo unticked or blocked).

## Non-goals
Agent-guided moves, setup checks on the new computer, copying git-ignored files (approaches 1 and 3, not chosen).

## Approaches considered
1. Agent prepares the move and guides the setup in chat; Switchboard executes — most help, largest change.
2. **Fix the dialog (chosen):** smaller defaults and per-repo problems instead of whole-move blockers. Cheapest; keeps the proven move pipeline.
3. Agent moves everything itself — drops rollback and secret checks.

## Left to the builder
- Where the auto-untick happens: the preview should return which repos it would exclude and why, so the UI and a run that does not go through the UI (Try again, Team move) agree. A run should never carry a repo the preview reported blocked unless the developer ticked it.
- The exact wording of the "only read" and "can't carry" marks; a D-number in `docs/decisions.md`; `docs/peers.md` updated; a What's-new entry (`src/core/tutorial.ts`).
- Tests: core (default ticks by evidence, blocked repo → excluded with reason, nothing left → blocker) and one two-process takeover test where one repo's remote is unreachable and the move succeeds with the other.
