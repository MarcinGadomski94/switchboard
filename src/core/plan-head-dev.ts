/**
 * D195 · a plan's **head dev** and the **interview gate** (`docs/plans.md` → *The head dev (D195)*,
 * *The interview before a plan (D195)*): the pure rules. The server side is
 * `src/server/plans/head-dev.ts`; this file has no I/O.
 *
 * - The interview record: what `plan_create` must carry (the questions asked and the developer's
 *   answers), its validation, and the text it adds to the plan's notes.
 * - The routing decision: which of a step's asks go to the head dev (a question, a needs-you stop)
 *   and which still go straight to the developer (tool permissions, merges, stopped or failed
 *   steps, account issues).
 * - The head dev's standing instruction, its first message (seed or catch-up interview), the message
 *   for each routed ask, and the note each answer appends to the plan's notes.
 * - Mapping the head dev's answers (one text per question) onto a question batch's answers.
 */
import type { PlanItem } from './plans.ts';

/** One question of the interview and the developer's answer. */
export interface PlanInterviewEntry {
  readonly question: string;
  readonly answer: string;
}

/** The interview record (at least one entry). */
export type PlanInterview = readonly PlanInterviewEntry[];

/** At most this many entries in one interview record. */
export const PLAN_INTERVIEW_ENTRIES_MAX = 200;
/** At most this many characters in one question or answer. */
export const PLAN_INTERVIEW_TEXT_MAX = 20_000;

/** The refusal of a `plan_create` without an interview (the tool answers it to the agent). */
export const INTERVIEW_REQUIRED_MESSAGE =
  'Interview the developer first: plan_create needs an interview record (interview: [{ question, answer }], at least one), so the plan\'s agents can run it without the developer. ' +
  'Ask the developer, in this chat and now (AskUserQuestion where it fits, at most 4 questions per card, follow-ups until nothing is open), everything the steps\' agents will need: ' +
  'requirements and acceptance criteria; product and design decisions; edge cases and error handling; test data, environments and test accounts; credentials and access; how to test and what "done" means; anything ambiguous in the tickets or the code. ' +
  'Then call plan_create again with every question and the developer\'s answer in interview. Never invent an answer: only what the developer said. ' +
  'The developer can let you skip this with Skip interview on the item Switchboard raised in their Needs you; only they can, and only for one plan_create.';

/**
 * Reads `value` as an interview record: an array of `{ question, answer }` with non-empty text
 * (trimmed), at least one, at most {@link PLAN_INTERVIEW_ENTRIES_MAX}, each text at most
 * {@link PLAN_INTERVIEW_TEXT_MAX} characters. `missing` when absent, `invalid` with the reason otherwise.
 */
export function readInterview(value: unknown): { readonly ok: true; readonly interview: PlanInterview } | { readonly ok: false; readonly kind: 'missing' | 'invalid'; readonly problem: string } {
  if (value === undefined || value === null) return { ok: false, kind: 'missing', problem: 'no interview record' };
  if (!Array.isArray(value)) return { ok: false, kind: 'invalid', problem: 'interview is a list of { question, answer }' };
  if (value.length === 0) return { ok: false, kind: 'missing', problem: 'the interview record is empty' };
  if (value.length > PLAN_INTERVIEW_ENTRIES_MAX) return { ok: false, kind: 'invalid', problem: `at most ${PLAN_INTERVIEW_ENTRIES_MAX} questions in one interview record` };
  const out: PlanInterviewEntry[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return { ok: false, kind: 'invalid', problem: `interview[${index}] is not { question, answer }` };
    const question = (entry as Record<string, unknown>)['question'];
    const answer = (entry as Record<string, unknown>)['answer'];
    if (typeof question !== 'string' || question.trim() === '') return { ok: false, kind: 'invalid', problem: `interview[${index}].question is empty` };
    if (typeof answer !== 'string' || answer.trim() === '') return { ok: false, kind: 'invalid', problem: `interview[${index}].answer is empty: give the developer's answer` };
    if (question.length > PLAN_INTERVIEW_TEXT_MAX || answer.length > PLAN_INTERVIEW_TEXT_MAX) return { ok: false, kind: 'invalid', problem: `interview[${index}] is longer than ${PLAN_INTERVIEW_TEXT_MAX} characters` };
    out.push({ question: question.trim(), answer: answer.trim() });
  }
  return { ok: true, interview: out };
}

/** The interview as the plan's notes start with it (and as the head dev gets it). */
export function interviewNotesText(interview: PlanInterview, heading = 'Interview with the developer (before the plan was made)'): string {
  const lines = interview.map((entry, index) => `${index + 1}. Q: ${entry.question}\n   A: ${entry.answer.replace(/\n/g, '\n      ')}`);
  return `${heading}:\n${lines.join('\n')}`;
}

/** The plan's notes after the interview: the interview first, then the notes the agent gave (if any). */
export function notesWithInterview(interview: PlanInterview, notes: string | null | undefined): string {
  const given = (notes ?? '').trim();
  return given === '' ? interviewNotesText(interview) : `${interviewNotesText(interview)}\n\n${given}`;
}

// ── routing ─────────────────────────────────────────────────────────────────

/** What a plan step can need the developer for (D195 ruling 2). */
export type PlanStepAskKind = 'question' | 'needs-you' | 'permission' | 'merge' | 'stopped' | 'failed' | 'account';

/** The asks routed to the head dev: a step's questions and its needs-you stops. */
export const HEAD_DEV_ROUTED_KINDS: readonly PlanStepAskKind[] = ['question', 'needs-you'];

/** The head dev session as routing sees it. */
export type HeadDevLiveness = 'ready' | 'none' | 'gone' | 'failed';

/** Why an ask went to the developer instead of the head dev (`null` = it goes to the head dev). */
export type HeadDevDirectReason = 'kind' | 'off' | 'plan-state' | 'no-head-dev' | 'head-dev-gone' | 'head-dev-failed';

/**
 * D195 · where a step's ask goes: the head dev for a question or a needs-you stop of a running or
 * paused plan whose switch is on and whose head dev is there; the developer for everything else
 * (tool permissions, merges, stopped or failed steps, account issues) and when the head dev cannot
 * take it.
 */
export function headDevRoute(input: { readonly kind: PlanStepAskKind; readonly planState: string; readonly routing: boolean; readonly headDev: HeadDevLiveness }): { readonly to: 'head-dev' } | { readonly to: 'developer'; readonly reason: HeadDevDirectReason } {
  if (!HEAD_DEV_ROUTED_KINDS.includes(input.kind)) return { to: 'developer', reason: 'kind' };
  if (!input.routing) return { to: 'developer', reason: 'off' };
  if (input.planState !== 'running' && input.planState !== 'paused') return { to: 'developer', reason: 'plan-state' };
  if (input.headDev === 'none') return { to: 'developer', reason: 'no-head-dev' };
  if (input.headDev === 'gone') return { to: 'developer', reason: 'head-dev-gone' };
  if (input.headDev === 'failed') return { to: 'developer', reason: 'head-dev-failed' };
  return { to: 'head-dev' };
}

/** A head dev session's liveness from its record (`null` = no such session). */
export function headDevLiveness(session: { readonly status: string; readonly closedAt: string | null } | null, known: boolean): HeadDevLiveness {
  if (!known) return 'none';
  if (!session || session.closedAt !== null) return 'gone';
  if (session.status === 'fail') return 'failed';
  return 'ready';
}

/** How long a held ask waits for the head dev to act before it falls back to the developer (20 minutes). */
export const HEAD_DEV_ANSWER_TIMEOUT_MS = 20 * 60_000;

/**
 * Whether a held ask falls back to the developer now: the head dev is gone or failed (at once),
 * or it has done nothing with it for `timeoutMs` (it is not working and has no question of its own
 * waiting for the developer: then it is still acting on it).
 */
export function headDevFallsBack(input: { readonly heldAt: number; readonly now: number; readonly timeoutMs: number; readonly headDev: HeadDevLiveness; readonly headDevWorking: boolean; readonly headDevAsking: boolean }): 'gone' | 'timeout' | null {
  if (input.headDev === 'gone' || input.headDev === 'none' || input.headDev === 'failed') return 'gone';
  if (input.headDevWorking || input.headDevAsking) return null;
  return input.now - input.heldAt >= input.timeoutMs ? 'timeout' : null;
}

// ── messages ────────────────────────────────────────────────────────────────

/**
 * The head dev's standing instruction (the start of its first message): it answers the plan's
 * step agents only from what is explicitly known, cites the source, asks the developer (in its own
 * chat, batched) for anything that would need an assumption, and relays every answer.
 */
export function headDevInstruction(input: { readonly planId: string; readonly planTitle: string }): string {
  return [
    `You are the head dev of the plan "${input.planTitle}" [${input.planId}] in Switchboard. The plan's steps run in their own agent sessions. When a step's agent asks a question or stops waiting for the developer, Switchboard sends the ask to you instead of the developer. Your job: answer it so the step can go on, without the developer whenever the answer is already known.`,
    'Rules (never break them):',
    '1. Never assume. Answer only from what is explicitly known: the plan\'s notes and the interview record, the tickets and their Jira context (plan_jira_context), the code and the repository (read them), and the developer\'s earlier answers. If an answer would need any assumption, guess or preference you cannot point to, do not answer it yourself.',
    '2. Cite the source of every answer: give plan_answer_step a source such as "plan notes: <the rule>", "interview: <question>", "ticket PROJ-12 acceptance criteria", "code: src/cart/total.ts line 40", or "developer, in my chat".',
    '3. When something needs the developer, ask the developer here, in your own chat, with AskUserQuestion (at most 4 questions per card): batch the open questions of several steps into one card when you can, say which step asks what, and offer the options the step gave. Never send the step a guess while you wait.',
    `4. Relay every answer with plan_answer_step (plan_id ${input.planId}, question_id from the message, one answer per question in order, the source, and from_developer: true when the developer gave it). One developer answer that settles several waiting steps is relayed to each of them. Switchboard appends every answer to the plan's notes so later steps never ask again.`,
    `5. You are responsible for the plan's delivery: when it needs it, change the plan yourself: items (plan_update_item: description and handover plan, replace or append), dependencies, the notes (plan_set_notes), and add or remove items. A running step does not see a change to its item or the notes until you tell it (plan_message_step). Tell the developer here, in your chat, what you changed and why. Never edit code, merge anything, or start or stop steps yourself.`,
    `6. Know the plan before you act: at the start, and again after any compaction or resume of this session, call plan_status (plan_id ${input.planId}: its items, the interview record, every answer recorded so far, the artifacts) and plan_get_item for each item you need, before you answer anything.`,
    `7. Switchboard tells you when a step finishes, stops, fails, gets red checks or is ready to merge. Then read it (plan_get_item), check its result against the plan's notes and the developer's decisions, and raise any conflict with the developer here.`,
    '8. Keep every step moving: a step whose work is finished but not marked done holds up everything after it. While the plan runs, Switchboard watches the running steps for you (do not poll or set timers yourself) and sends you a step check when one has stopped, gone quiet or run past its estimate. For each step in it: read it (plan_get_item: its agent\'s last message, its todo, PR and checks). Work finished but the todo still open: tell its agent with plan_message_step to verify the result and mark its todo done, or to say what is missing. Waiting for something that is over or will never come (a build, a check, a command): tell its agent so, and how to go on. Really working: leave it alone. If a step you already messaged is in the next check and nothing moved, or it needs a decision or a restart, tell the developer here what is stuck and what you suggest. Never treat a step as done because it looks done.',
    'If an ask waits on you for too long, or this session stops, Switchboard gives it back to the developer.',
  ].join('\n');
}

/**
 * 2026-12-15: the message an open head dev session gets when Switchboard's head dev rules changed since its
 * first message (an update): the current rules replace the ones it was given, and it reloads the plan.
 */
export function headDevRulesUpdateMessage(input: { readonly planId: string; readonly planTitle: string }): string {
  return [
    'Switchboard was updated and your rules as head dev changed. These replace the rules in your first message, and your tools may have changed too (use them as they are listed now):',
    headDevInstruction(input),
    `Now reload the plan: plan_status with plan_id ${input.planId}, then plan_get_item for the items you need. No reply to the developer is needed unless something changed for them.`,
  ].join('\n\n');
}

/** One item of the plan as the head dev's first message lists it. */
export interface HeadDevSeedItem {
  readonly label: string;
  readonly id: string;
  readonly title: string;
  readonly state: string;
  /** The item's brief (its todo's description and plan), may be cut by the caller. */
  readonly brief: string;
}

/** The longest brief the seed lists per item (the head dev reads the rest with plan_get_item). */
export const HEAD_DEV_SEED_BRIEF_MAX = 2_000;

/**
 * The head dev's first message: its standing instruction, then the plan (items and briefs), its
 * notes, the interview record and the plan's context (a Jira plan's epic). `catchUp` (a plan that
 * existed before D195, without an interview record): the head dev first interviews the developer
 * once, in one batch, about what the remaining steps will need, and records the answers in the
 * plan's notes.
 */
export function headDevSeedMessage(input: {
  readonly planId: string;
  readonly planTitle: string;
  readonly items: readonly HeadDevSeedItem[];
  readonly notes: string | null;
  readonly interview: PlanInterview | null;
  readonly context: string;
  readonly catchUp: boolean;
}): string {
  const cut = (text: string): string => (text.length > HEAD_DEV_SEED_BRIEF_MAX ? `${text.slice(0, HEAD_DEV_SEED_BRIEF_MAX - 1).trimEnd()}… (the rest: plan_get_item)` : text);
  const items = input.items.length === 0
    ? 'The plan has no items yet: they are added later (plan_status shows them).'
    : `Its items (plan_get_item for an item's full brief; plan_status for the current states):\n${input.items
        .map((item) => {
          const brief = item.brief.trim();
          return `- ${item.label} [${item.id}] ${item.title} (${item.state})${brief === '' ? '' : `\n  ${cut(brief).replace(/\n+/g, '\n  ')}`}`;
        })
        .join('\n')}`;
  const notes = (input.notes ?? '').trim();
  const parts = [
    headDevInstruction({ planId: input.planId, planTitle: input.planTitle }),
    items,
    notes === '' ? 'The plan has no notes yet.' : `The plan's notes (every step gets them in its brief):\n${notes}`,
    input.interview && input.interview.length > 0 ? interviewNotesText(input.interview, 'The interview record') : 'There is no interview record for this plan.',
  ];
  if (input.context.trim() !== '') parts.push(input.context.trim());
  if (input.catchUp) {
    parts.push(
      [
        'This plan was made before Switchboard had head devs, so nobody interviewed the developer for it. Do that now, once:',
        `1. Read the plan: the items that are not done yet (plan_status with plan_id ${input.planId}, plan_get_item for their briefs), the notes above${input.context.trim() !== '' ? ', the Jira context (plan_jira_context)' : ''} and the code.`,
        '2. Work out what the remaining steps will need from the developer to finish without them: requirements, decisions, edge cases, test data and environments, access, what "done" means.',
        '3. Ask the developer once, in one batch, here in your chat (AskUserQuestion, at most 4 questions per card; several cards if needed, one after the other). Do not ask what the plan already answers.',
        `4. Record the answers in the plan's notes with plan_set_notes (plan_id ${input.planId}, append: true), citing that the developer gave them.`,
        'The steps keep running meanwhile: a step that needs something before you are done sends you its ask as usual.',
      ].join('\n'),
    );
  } else {
    parts.push('Nothing to do now: wait for the steps\' asks.');
  }
  return parts.join('\n\n');
}

/** One question of a step's ask, as the head dev gets it. */
export interface HeadDevAskQuestion {
  readonly text: string;
  readonly header?: string | null;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description?: string | null }>;
  readonly multiSelect: boolean;
}

/** The message the head dev gets for a routed ask (a step's question batch, or its needs-you stop). */
export function headDevAskMessage(input: {
  readonly planId: string;
  readonly planTitle: string;
  readonly questionId: string;
  readonly step: { readonly label: string; readonly title: string; readonly sessionId: string; readonly agent: string };
  readonly kind: 'question' | 'needs-you';
  readonly questions: readonly HeadDevAskQuestion[];
  readonly ask: string | null;
}): string {
  const who = `step ${input.step.label} "${input.step.title}" (its agent: ${input.step.agent}, session ${input.step.sessionId})`;
  const head = input.kind === 'question'
    ? `Plan "${input.planTitle}" [${input.planId}]: ${who} asks ${input.questions.length === 1 ? 'a question' : `${input.questions.length} questions`} (question_id ${input.questionId}).`
    : `Plan "${input.planTitle}" [${input.planId}]: ${who} ended its turn waiting for the developer (question_id ${input.questionId}).`;
  const body = input.kind === 'question'
    ? input.questions
        .map((question, index) => {
          const options = question.options.map((option) => `   - ${option.label}${option.description ? `: ${option.description}` : ''}`).join('\n');
          return `${index + 1}. ${question.header ? `[${question.header}] ` : ''}${question.text}${question.multiSelect ? ' (several options may be chosen: join their labels with ", ")' : ''}${options === '' ? '' : `\n${options}`}`;
        })
        .join('\n')
    : `What it says:\n${(input.ask ?? '').trim() || '(no text: read its last message in its session)'}`;
  const how = input.kind === 'question'
    ? `Answer with plan_answer_step (plan_id ${input.planId}, question_id ${input.questionId}, answers: one per question in this order: an option's label, or your own text; source; from_developer when the developer gave it).`
    : `Answer with plan_answer_step (plan_id ${input.planId}, question_id ${input.questionId}, answers: [your reply to the step's agent], source; from_developer when the developer gave it): Switchboard sends the step your reply.`;
  return [head, body, how, 'Only from what is explicitly known, with its source; anything that needs an assumption: ask the developer here first (batch it with other open asks).'].join('\n\n');
}

/** The message the head dev gets when the plan's agent records the interview after the plan was made (a Jira import's). */
export function headDevInterviewMessage(input: { readonly planId: string; readonly planTitle: string; readonly interview: PlanInterview; readonly by: string }): string {
  return [`The developer was interviewed about the plan "${input.planTitle}" [${input.planId}] (recorded by ${input.by}). It is in the plan's notes too; use it as a source.`, interviewNotesText(input.interview, 'The interview record')].join('\n\n');
}

/** What a step's agent gets for a needs-you stop the head dev answered. */
export function headDevReplyText(input: { readonly answer: string; readonly source: string; readonly fromDeveloper: boolean }): string {
  return `Answer from the plan's head dev${input.fromDeveloper ? ' (the developer decided it)' : ''}:\n${input.answer.trim()}\n\nSource: ${input.source.trim()}\n\nGo on with your task.`;
}

/** The line each answer appends to the plan's notes (so later steps never ask again). */
export function headDevAnswerNote(input: { readonly stepLabel: string; readonly questions: readonly string[]; readonly answers: readonly string[]; readonly source: string; readonly fromDeveloper: boolean }): string {
  const by = input.fromDeveloper ? 'the developer' : 'the head dev';
  const pairs = input.questions.length > 0
    ? input.questions.map((question, index) => `Q: ${question}\nA: ${input.answers[index] ?? ''}`).join('\n')
    : `A: ${input.answers.join('\n')}`;
  return `Answered for ${input.stepLabel} by ${by} (source: ${input.source.trim()}):\n${pairs}`;
}

/** The plan's activity line when a held ask goes back to the developer. */
export function headDevFallbackText(stepLabel: string, why: 'gone' | 'timeout' | 'off' | 'plan-over', minutes: number): string {
  const reason = why === 'timeout' ? `the head dev did not act on it within ${minutes} min` : why === 'gone' ? 'the head dev session is gone or stopped' : why === 'off' ? 'questions no longer go to the head dev' : 'the plan is over';
  return `${stepLabel}'s ask is back in your Needs you: ${reason}`;
}

// ── step events (D197) ──────────────────────────────────────────────────────

/** D197: what happened to a step that the head dev is told about. */
export type HeadDevStepEventKind = 'done' | 'stopped' | 'failed' | 'red-checks' | 'ready-to-merge';

/** D197: one step event; `key` is unique per transition (the same item and event is never told twice). */
export interface HeadDevStepEvent {
  readonly key: string;
  readonly kind: HeadDevStepEventKind;
  readonly item: Pick<PlanItem, 'id' | 'key' | 'title' | 'note' | 'reason'>;
}

/**
 * D197 · the events a plan's items are in now: done (with its done time), stopped (D120, its
 * episode), failed (its run's start), red checks (the reading) and waiting for the developer's
 * Merge or confirmation. The caller tells the head dev each key it has not told before.
 */
export function headDevStepEvents(items: readonly Pick<PlanItem, 'id' | 'key' | 'title' | 'note' | 'reason' | 'state' | 'storedState' | 'waitingOn' | 'waitingSince' | 'doneAt' | 'startedAt' | 'stoppedSince' | 'checks'>[]): HeadDevStepEvent[] {
  const out: HeadDevStepEvent[] = [];
  for (const item of items) {
    const add = (kind: HeadDevStepEventKind, stamp: string | null | undefined): void => void out.push({ key: `${item.id}:${kind}:${stamp ?? ''}`, kind, item });
    if (item.storedState === 'done') add('done', item.doneAt);
    else if (item.storedState === 'failed') add('failed', item.startedAt);
    else if (item.state === 'stopped') add('stopped', item.stoppedSince ?? item.reason);
    if (item.storedState !== 'done' && item.checks?.state === 'red') add('red-checks', `${item.checks.sha ?? ''}:${item.checks.summary ?? ''}`);
    if (item.storedState === 'running' && (item.waitingOn === 'merge' || item.waitingOn === 'confirm')) add('ready-to-merge', item.waitingSince);
  }
  return out;
}

/** D197: the short message the head dev gets for a step event. */
export function headDevStepEventMessage(input: { readonly planId: string; readonly planTitle: string; readonly event: HeadDevStepEvent }): string {
  const { item, kind } = input.event;
  const label = item.key !== null && !item.title.startsWith(item.key) ? `${item.key} "${item.title}"` : `"${item.title}"`;
  const what =
    kind === 'done' ? `is done${item.note ? ` (${item.note})` : ''}`
    : kind === 'stopped' ? `stopped: its agent ended its turn without finishing${item.reason ? ` ("${item.reason}")` : ''}`
    : kind === 'failed' ? `failed${item.reason ? `: ${item.reason}` : ''}`
    : kind === 'red-checks' ? `has red checks${item.note ? ` (${item.note})` : ''}`
    : 'is ready for the developer to merge (or confirm)';
  return `Plan "${input.planTitle}" [${input.planId}]: step ${label} [${item.id}] ${what}. Read it with plan_get_item (plan_id ${input.planId}, item ${item.key ?? item.id}), check its result against the plan's notes and the developer's decisions, and raise any conflict with the developer here.`;
}

// ── step checks (D217) ──────────────────────────────────────────────────────

/** D217: a running step is looked at this long after it started, and again this long after each check (30 minutes). */
export const HEAD_DEV_STEP_CHECK_MS = 30 * 60_000;
/** D217: how long a step without an estimate runs before it counts as long. */
export const STEP_CHECK_NO_ESTIMATE_MINUTES = 60;

/** D217: why the head dev should look at a running step. */
export type HeadDevStepCheckReason = 'stopped' | 'quiet' | 'overdue';

/** D217: one step of a step check. */
export interface HeadDevStepCheck {
  readonly item: Pick<PlanItem, 'id' | 'key' | 'title' | 'estimateMinutes' | 'waitingOn' | 'checks' | 'reason'>;
  readonly reason: HeadDevStepCheckReason;
  readonly runningMinutes: number;
  readonly quietMinutes: number | null;
  /** Its todo's state, `null` = its todo is gone. */
  readonly todoState: string | null;
}

/**
 * D217 · whether a running step needs the head dev's look: its agent stopped, nothing happened in
 * its session for `afterMs`, or it runs past its estimate. `null` = fine, or it waits for the
 * developer or an answer (those have their own way).
 */
export function headDevStepCheckReason(input: { readonly item: Pick<PlanItem, 'state' | 'estimateMinutes' | 'startedAt' | 'stoppedSince' | 'stoppedBy'>; readonly lastActivityAt: string | null; readonly now: number; readonly afterMs: number }): HeadDevStepCheckReason | null {
  const { item, now, afterMs } = input;
  // Just stopped: the step event (D197) said so; an account that needs the developer: only they can help.
  if (item.state === 'stopped') return item.stoppedBy === 'account' || (item.stoppedSince != null && now - Date.parse(item.stoppedSince) < afterMs) ? null : 'stopped';
  if (item.state !== 'running' || item.startedAt === null) return null;
  const started = Date.parse(item.startedAt);
  if (now - Math.max(started, input.lastActivityAt === null ? 0 : Date.parse(input.lastActivityAt)) >= afterMs) return 'quiet';
  return now - started > (item.estimateMinutes ?? STEP_CHECK_NO_ESTIMATE_MINUTES) * 60_000 ? 'overdue' : null;
}

/** D217: the message the head dev gets for the steps to look at now. */
export function headDevStepCheckMessage(input: { readonly planId: string; readonly planTitle: string; readonly steps: readonly HeadDevStepCheck[] }): string {
  const lines = input.steps.map(({ item, reason, runningMinutes, quietMinutes, todoState }) => {
    const why = reason === 'stopped' ? 'its agent stopped without finishing' : reason === 'quiet' ? 'nothing has happened in its session for a while' : 'it runs longer than estimated';
    const facts = [
      `running for ${runningMinutes} min${item.estimateMinutes === null ? '' : ` (estimate ${item.estimateMinutes})`}`,
      ...(quietMinutes === null ? [] : [`last activity ${quietMinutes} min ago`]),
      `its todo: ${todoState ?? 'gone'}`,
      ...(item.waitingOn ? [`waiting on ${item.waitingOn}`] : []),
      ...(item.checks ? [`PR checks ${item.checks.state}`] : []),
    ];
    return `- ${item.key ?? item.title} [${item.id}]: ${why} (${facts.join('; ')})`;
  });
  return `Step check of the plan "${input.planTitle}" [${input.planId}]:\n${lines.join('\n')}\n\nRead each with plan_get_item and get it moving, as your rule 8 says. If all is well, no reply is needed.`;
}

// ── answers ─────────────────────────────────────────────────────────────────

/** An answer to one question of a batch, as `POST /api/questions/batch/{id}/answers` takes it. */
export type HeadDevBatchAnswer = { readonly questionId: string; readonly answerIndex: number } | { readonly questionId: string; readonly answerIndexes: readonly number[] } | { readonly questionId: string; readonly text: string };

/**
 * Maps the head dev's answers (one text per question, in order) onto a batch's answers: an option's
 * label (any case) is that option; a multi-select question's labels joined with ", " are those
 * options; anything else is an own answer (text, at most 2,000 characters).
 */
export function batchAnswers(
  questions: ReadonlyArray<{ readonly id: string; readonly options: ReadonlyArray<{ readonly label: string }>; readonly multiSelect: boolean }>,
  answers: readonly string[],
): { readonly ok: true; readonly answers: HeadDevBatchAnswer[] } | { readonly ok: false; readonly problem: string } {
  if (answers.length !== questions.length) return { ok: false, problem: `give one answer per question: ${questions.length} question${questions.length === 1 ? '' : 's'}, ${answers.length} answer${answers.length === 1 ? '' : 's'}` };
  const out: HeadDevBatchAnswer[] = [];
  for (const [index, question] of questions.entries()) {
    const raw = (answers[index] ?? '').trim();
    if (raw === '') return { ok: false, problem: `answer ${index + 1} is empty` };
    const find = (label: string): number => question.options.findIndex((option) => option.label.trim().toLowerCase() === label.trim().toLowerCase());
    const single = find(raw);
    if (single >= 0) {
      out.push(question.multiSelect ? { questionId: question.id, answerIndexes: [single] } : { questionId: question.id, answerIndex: single });
      continue;
    }
    if (question.multiSelect) {
      const parts = raw.split(',').map((part) => part.trim()).filter((part) => part !== '');
      const indexes = parts.map(find);
      if (parts.length > 1 && indexes.every((found) => found >= 0)) {
        out.push({ questionId: question.id, answerIndexes: [...new Set(indexes)] });
        continue;
      }
    }
    if (raw.length > 2_000) return { ok: false, problem: `answer ${index + 1} is longer than 2,000 characters` };
    out.push({ questionId: question.id, text: raw });
  }
  return { ok: true, answers: out };
}

// ── the view ────────────────────────────────────────────────────────────────

/** What the head dev is doing, as the plan page shows it. */
export type PlanHeadDevStatus = 'off' | 'starting' | 'idle' | 'working' | 'asking-you' | 'gone';

/** D195 · a plan's head dev on `GET /api/plans/{id}` (`Plan.headDev`). */
export interface PlanHeadDevView {
  /** The head dev's session (this machine's id), `null` while none was started. */
  readonly sessionId: string | null;
  /** "Questions go to the head dev" (on by default). */
  readonly routing: boolean;
  readonly status: PlanHeadDevStatus;
  /** Asks waiting on the head dev now. */
  readonly held: number;
  /** The plan was made with an interview record. */
  readonly interviewed: boolean;
  /** Why the head dev could not be started (the last try), `null` = no problem. */
  readonly problem: string | null;
  /** D218: the step watch (D217) of a running or paused plan; absent otherwise and from an older computer. */
  readonly watch?: PlanStepWatch;
}

/** D218 · what the step watch looks at now: every started step that is not done. */
export interface PlanStepWatch {
  /** The minutes a step may be quiet, and between two checks. */
  readonly everyMinutes: number;
  readonly steps: ReadonlyArray<{
    readonly itemId: string;
    /** The last thing that happened in its session. */
    readonly lastActivityAt: string | null;
    /** When the head dev was last asked to check it (since Switchboard started). */
    readonly checkedAt: string | null;
    /** No check of it before this time. */
    readonly nextAt: string;
  }>;
}

/** D195 · one ask the head dev got, for the plan page's "Questions answered" log (`Plan.headDevLog`, newest first). */
export interface PlanHeadDevEntry {
  readonly id: string;
  readonly itemId: string;
  readonly stepLabel: string;
  readonly kind: 'question' | 'needs-you';
  /** The question(s), joined; a needs-you stop's ask. */
  readonly question: string;
  /** `held`: waiting on the head dev; `answered`; `fallback`: given back to the developer; `closed`: answered elsewhere or gone. */
  readonly state: 'held' | 'answered' | 'fallback' | 'closed';
  readonly answer: string | null;
  readonly source: string | null;
  /** The developer gave the answer (through the head dev). */
  readonly byDeveloper: boolean;
  readonly at: string;
  readonly answeredAt: string | null;
  readonly fallbackReason: string | null;
}

/** The head dev's status from its session and the plan. */
export function headDevStatus(input: { readonly routing: boolean; readonly sessionId: string | null; readonly session: { readonly status: string; readonly closedAt: string | null } | null; readonly asking: boolean; readonly planOver: boolean }): PlanHeadDevStatus {
  if (!input.routing || input.planOver) return 'off';
  if (input.sessionId === null) return 'starting';
  if (!input.session || input.session.closedAt !== null || input.session.status === 'fail') return 'gone';
  if (input.asking) return 'asking-you';
  return input.session.status === 'run' ? 'working' : 'idle';
}

/** An agent title is 1–80 characters (D22): the head dev's is cut to fit. */
const HEAD_DEV_TITLE_MAX = 80;

/** The head dev session's title ("Head dev · <plan>", at most 80 characters). */
export function headDevTitle(planTitle: string): string {
  const title = `Head dev · ${planTitle.trim()}`;
  return title.length > HEAD_DEV_TITLE_MAX ? `${title.slice(0, HEAD_DEV_TITLE_MAX - 1).trimEnd()}…` : title;
}
