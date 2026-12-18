import { useEffect, useState } from 'react';
import type { InboxItem } from '../../core/api.ts';
import { type Plan, type PlanItem, PLAN_PICK_REPOS_REASON } from '../../core/plans.ts';
import { api } from '../api/client.ts';
import { useApi } from '../api/useApi.ts';
import { useHubEvent } from '../api/useHub.ts';
import { Link, useRouter } from '../router.tsx';
import { useLayout } from '../shell/useLayout.ts';
import { useToasts } from '../toast/ToastHost.tsx';
import { plansApi, refusalCode, refusalText } from './api.ts';
import { AddItemsDialog, LimitsDialog, MergeModeDialog } from './dialogs.tsx';
import { PlanDeleteButton } from './PlanDelete.tsx';
import { PlanDetail } from './PlanDetail.tsx';
import { GraphLegend, PlanGraph } from './PlanGraph.tsx';
import { PlansOff } from './PlansPage.tsx';
import { PlanTimeline } from './PlanTimeline.tsx';
import { PlanEdgeProposals, PlanJiraPanel, jiraApi } from './jira/index.ts';
import { useSessionListOf } from '../api/session-list.ts';
import { displayTitle } from '../../core/session-title.ts';
import {
  STATE_LOOK,
  STOPPED_LABEL,
  canEditDependencies,
  canReopen,
  earlyStartWarning,
  editHint,
  inlineAction,
  itemSessionId,
  itemsWaitingForRepos,
  limitsChip,
  mergeModeChip,
  planStateText,
  progressText,
  refuseEdge,
  repoLine,
  restartableItems,
  statusLine,
  stoppedChip,
  targetChip,
  timeLeftText,
} from './model.ts';
import { putPlan, reloadPlans, usePlans } from './store.ts';
import './plans.css';

/** The plan page's views. */
type PlanTab = 'graph' | 'timeline' | 'list';

const TABS: readonly { readonly id: PlanTab; readonly label: string }[] = [
  { id: 'graph', label: 'Graph' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'list', label: 'List' },
];

/** The dialog open on the page. */
type Open = 'start' | 'mode' | 'limits' | 'add' | null;

/** The List view (also the phone's layout): compact rows with an inline Answer / Merge. */
function PlanList({ plan, selectedId, onSelect, onOpen, onMerged }: { readonly plan: Plan; readonly selectedId: string | null; readonly onSelect: (itemId: string) => void; readonly onOpen: (item: PlanItem) => void; readonly onMerged: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // D121: the done row whose ⋯ menu (Reopen) is open.
  const [menu, setMenu] = useState<string | null>(null);
  return (
    <div className="sb-plan-rows" data-testid="plan-list">
      {error ? <div className="sb-plan-error">{error}</div> : null}
      {plan.items.map((item) => {
        const look = STATE_LOOK[item.state];
        const action = inlineAction(item);
        // D120: a row opens the item's run session; Details shows its detail (an item without a session: the row does).
        // D139: a stopped item whose agent failed opens its detail (Restart there), not its stopped session.
        const opensSession = itemSessionId(item) !== null && item.stoppedBy === undefined;
        return (
          <div key={item.id} className="sb-plan-row" data-testid="plan-row" data-item-id={item.id} data-state={item.state} aria-selected={selectedId === item.id}>
            <button
              type="button"
              className="sb-button sb-plan-row__main"
              data-opens-session={opensSession || undefined}
              title={opensSession ? 'Open its session' : undefined}
              aria-label={opensSession ? `${item.key ? `${item.key} ` : ''}${item.title}: ${statusLine(item, plan.items)}. Open its session` : undefined}
              onClick={() => (opensSession ? onOpen(item) : onSelect(item.id))}
            >
              <span className="sb-plan-row__icon" style={{ color: look.color }} aria-hidden="true">
                {look.icon}
              </span>
              <span className="sb-plan-row__key">{item.key ?? ''}</span>
              <span className="sb-plan-row__title">
                {earlyStartWarning(item) ? (
                  <span className="sb-plan-row__warning" data-testid="plan-row-warning" title={earlyStartWarning(item) ?? undefined} aria-label={earlyStartWarning(item) ?? undefined}>
                    ⚠{' '}
                  </span>
                ) : null}
                {item.title}
              </span>
              <span className="sb-plan-row__status" title={item.state === 'needs-you' ? (item.reason ?? undefined) : undefined} style={{ color: item.state === 'waiting' || item.state === 'ready' ? undefined : look.color }}>
                {statusLine(item, plan.items)}
              </span>
              <span className="sb-plan-row__repo">{repoLine(item, plan)}</span>
            </button>
            {opensSession && action !== 'answer' ? (
              <button type="button" className="sb-button sb-plan-btn sb-plan-btn--ghost sb-plan-row__details" data-testid="plan-row-details" aria-label={`Details of ${item.key ?? item.title}`} title="Details" aria-pressed={selectedId === item.id} onClick={() => onSelect(item.id)}>
                ⓘ
              </button>
            ) : null}
            {canReopen(plan, item) ? (
              <span className="sb-plan-row__more">
                <button type="button" className="sb-button sb-plan-btn sb-plan-btn--ghost" data-testid="plan-row-more" aria-label={`More for ${item.key ?? item.title}`} aria-expanded={menu === item.id} onClick={() => setMenu(menu === item.id ? null : item.id)}>
                  ⋯
                </button>
                {menu === item.id ? (
                  <span className="sb-plan-row__menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="sb-button sb-plan-btn"
                      data-testid="plan-row-reopen"
                      disabled={busy !== null}
                      title="It runs again: its todo is reopened; the items that started after it are flagged"
                      onClick={() => {
                        setBusy(item.id);
                        setError(null);
                        plansApi
                          .reopenItem(plan.id, item.id)
                          .then(
                            () => {
                              setMenu(null);
                              onMerged();
                            },
                            (caught: unknown) => setError(refusalText(caught)),
                          )
                          .finally(() => setBusy(null));
                      }}
                    >
                      Reopen
                    </button>
                  </span>
                ) : null}
              </span>
            ) : null}
            {/* D139: an item whose agent failed: Restart (the same session goes on). */}
            {item.stoppedBy !== undefined && restartableItems(plan).some((candidate) => candidate.id === item.id) ? (
              <button
                type="button"
                className="sb-button sb-plan-btn sb-plan-btn--primary"
                data-testid="plan-row-restart"
                disabled={busy !== null}
                onClick={() => {
                  setBusy(item.id);
                  setError(null);
                  plansApi
                    .restartItem(plan.id, item.id)
                    .then(
                      () => onMerged(),
                      (caught: unknown) => setError(refusalText(caught)),
                    )
                    .finally(() => setBusy(null));
                }}
              >
                Restart
              </button>
            ) : null}
            {action === 'answer' ? (
              <button type="button" className="sb-button sb-plan-btn" data-testid="plan-row-answer" onClick={() => onSelect(item.id)}>
                Answer
              </button>
            ) : null}
            {action === 'merge' ? (
              <button
                type="button"
                className="sb-button sb-plan-btn sb-plan-btn--primary"
                data-testid="plan-row-merge"
                disabled={busy !== null}
                onClick={() => {
                  setBusy(item.id);
                  setError(null);
                  plansApi
                    .mergeItem(plan.id, item.id)
                    .then(onMerged, (caught: unknown) => setError(refusalText(caught)))
                    .finally(() => setBusy(null));
                }}
              >
                Merge
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * D99 · a plan's page (`/plans/{id}`, `docs/plans-ui.md` → *The plan page*): the header (title,
 * the external key, ⎇ target → base; progress "4/7 done", its bar, "~3h left"; the merge-mode,
 * limits and critical-path chips; ✎ Edit dependencies, ⏸ Pause / ▶ Resume, Delete plan…, ▶ Start plan), the
 * Graph / Timeline / List tabs, the dependency editor and the selected item's detail under
 * them. Phone: the List with the detail full screen ("‹ <plan>"); tablet: the Graph scrolls
 * sideways. Live on `planChanged` (the shared store) and the Inbox.
 */
export function PlanPage({ planId }: { readonly planId: string }) {
  const { on, plans, loaded } = usePlans();
  const layout = useLayout();
  const phone = layout === 'phone';
  const { show } = useToasts();
  const { navigate } = useRouter();
  const [tab, setTab] = useState<PlanTab>('graph');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [critical, setCritical] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editFirst, setEditFirst] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [jiraOpen, setJiraOpen] = useState(true);
  const sessions = useSessionListOf();
  const inbox = useApi(api.inbox);
  useHubEvent('inboxChanged', () => inbox.reload());
  useHubEvent('planChanged', (payload) => {
    if (payload.planId === planId) {
      inbox.reload();
    }
  });
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    void reloadPlans();
  }, [planId]);

  const plan = plans.find((candidate) => candidate.id === planId) ?? null;
  if (!on) return loaded ? <PlansOff /> : <div className="sb-plan-page" />;
  if (!plan) {
    return (
      <div className="sb-plan-off" data-testid="plan-missing">
        <div className="sb-plan-off__title">{loaded ? 'No such plan' : 'Reading the plan…'}</div>
        <Link to={{ view: 'plans' }} className="sb-button sb-plan-btn">
          ‹ Plans
        </Link>
      </div>
    );
  }
  const remote = plan.machine !== null;
  const selected: PlanItem | null = plan.items.find((item) => item.id === selectedId) ?? null;
  const toast = (text: string): void => show({ id: `plan-${Date.now()}`, title: 'Plans', sub: 'now', branch: '', text, sessionId: null });
  const changed = (answer?: Plan): void => {
    if (answer) putPlan(answer);
    else void reloadPlans();
    inbox.reload();
  };
  const act = async (action: () => Promise<Plan>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      changed(await action());
    } catch (caught) {
      setError(refusalText(caught));
    } finally {
      setBusy(false);
    }
  };

  // D120: one click to the item's run session (a paired machine's too: `r~<machine>~<id>`); its detail is a second affordance.
  const openSession = (item: PlanItem): void => {
    const sessionId = itemSessionId(item);
    if (sessionId) navigate({ view: 'session', id: sessionId, tab: 'chat' });
    else setSelectedId(item.id);
  };
  const pickCard = (item: PlanItem): void => {
    if (!editing) {
      openSession(item);
      return;
    }
    if (editFirst === null) {
      setEditFirst(item.id);
      return;
    }
    if (editFirst === item.id) {
      setEditFirst(null);
      return;
    }
    const refusal = refuseEdge(plan, editFirst, item.id);
    const from = editFirst;
    setEditFirst(null);
    if (refusal) {
      toast(refusal);
      return;
    }
    void plansApi.addEdge(plan.id, from, item.id).then(changed, (caught: unknown) => toast(refusalCode(caught) === 'cycle' ? (refuseEdge(plan, from, item.id) ?? `Refused: ${refusalText(caught)}`) : `Refused: ${refusalText(caught)}`));
  };
  const proposeOrder = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await jiraApi.askForOrder(plan.id);
      const source = (sessions.data ?? []).find((session) => session.id === plan.sourceSessionId);
      toast(`Asked ${source ? displayTitle(source) : 'the plan\'s session'} to propose the order — suggestions will appear above the graph`);
    } catch (caught) {
      setError(refusalText(caught));
    } finally {
      setBusy(false);
    }
  };
  // D115: Ask again: the plan's agent picks the repositories of the items without any.
  const askForRepos = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const answer = await jiraApi.askForRepos(plan.id);
      const source = (sessions.data ?? []).find((session) => session.id === plan.sourceSessionId);
      toast(`Asked ${source ? displayTitle(source) : "the plan's session"} to pick the repositories of ${answer.items} item${answer.items === 1 ? '' : 's'}`);
    } catch (caught) {
      setError(refusalText(caught));
    } finally {
      setBusy(false);
    }
  };
  const removeEdge = (from: string, to: string): void => {
    void plansApi.removeEdge(plan.id, from, to).then(changed, (caught: unknown) => toast(refusalText(caught)));
  };
  const first = editFirst ? (plan.items.find((item) => item.id === editFirst) ?? null) : null;
  const finished = plan.state === 'done' || plan.state === 'cancelled';
  const waitingForRepos = finished ? [] : itemsWaitingForRepos(plan);
  const showDetail = selected !== null;
  const detail = selected ? <PlanDetail plan={plan} item={selected} inbox={inbox.data ?? ([] as InboxItem[])} onChanged={changed} onBack={phone ? () => setSelectedId(null) : null} /> : null;

  if (phone && showDetail) {
    return (
      <div className="sb-plan-page sb-plan-page--detail" data-testid="plan-page" data-plan-id={plan.id}>
        {detail}
      </div>
    );
  }
  const view: PlanTab = phone ? 'list' : tab;

  return (
    <div className="sb-plan-page" data-testid="plan-page" data-plan-id={plan.id} data-state={plan.state}>
      <header className="sb-plan-header sb-plan-header--plan">
        <div className="sb-plan-header__main">
          {!phone ? (
            <Link to={{ view: 'plans' }} className="sb-plan-crumb" data-testid="plan-back">
              Plans ›
            </Link>
          ) : null}
          <h1 className="sb-plan-title" data-testid="plan-title">
            {plan.title}
          </h1>
          {plan.external ? (
            <span className="sb-plan-chip" data-testid="plan-external">
              {plan.external.key}
            </span>
          ) : null}
          <span className="sb-plan-chip sb-plan-branch" data-testid="plan-target">
            {targetChip(plan)}
          </span>
          {plan.tests === 'local' ? (
            <span className="sb-plan-chip" data-testid="plan-tests-chip" title={plan.testsReason ?? 'Set by you'}>
              tests: local
            </span>
          ) : null}
          <span className="sb-plan-state" data-state={plan.state} data-testid="plan-state">
            {planStateText(plan)}
          </span>
          {stoppedChip(plan) ? (
            <span className="sb-plan-chip sb-plan-stopped-chip" data-testid="plan-stopped" title={STOPPED_LABEL}>
              ■ {stoppedChip(plan)}
            </span>
          ) : null}
        </div>
        <div className="sb-plan-progress sb-plan-progress--header" data-testid="plan-progress">
          <span className="sb-plan-progress__text">{progressText(plan)}</span>
          <span className="sb-plan-progress__bar">
            <span className="sb-plan-progress__fill" style={{ width: `${plan.progress.percent}%` }} />
          </span>
          <span className="sb-plan-progress__left" data-testid="plan-left">
            {timeLeftText(plan) ?? ''}
          </span>
        </div>
        <div className="sb-plan-chips">
          <button type="button" className="sb-button sb-plan-chip sb-plan-chip--button" data-testid="plan-mode-chip" data-mode={plan.mergeMode ?? 'unset'} disabled={finished || remote} onClick={() => setOpen(plan.state === 'draft' ? 'start' : 'mode')}>
            {mergeModeChip(plan)}
          </button>
          <button type="button" className="sb-button sb-plan-chip sb-plan-chip--button" data-testid="plan-limits-chip" disabled={finished || remote} onClick={() => setOpen('limits')}>
            {limitsChip(plan)}
          </button>
          {Object.keys(plan.accounts ?? {}).length > 0 ? (
            // D138: the plan's own account (set in the limits dialog, or at Start).
            <button type="button" className="sb-button sb-plan-chip sb-plan-chip--button" data-testid="plan-account-chip" disabled={finished || remote} onClick={() => setOpen('limits')}>
              Own account
            </button>
          ) : null}
          {plan.headDev?.sessionId && !remote ? (
            // D195: the plan's head dev (answers the steps' questions); its chat.
            <Link to={{ view: 'session', id: plan.headDev.sessionId, tab: 'chat' }} className="sb-button sb-plan-chip sb-plan-chip--button" data-testid="plan-head-dev" title={`Questions go to the head dev: ${plan.headDev.routing ? 'on' : 'off'}`}>
              Head dev · {plan.headDev.status}
              {plan.headDev.held > 0 ? ` · ${plan.headDev.held} waiting` : ''}
            </Link>
          ) : null}
          <button type="button" className="sb-button sb-plan-chip sb-plan-chip--button" data-testid="plan-critical-chip" aria-pressed={critical} data-on={critical || undefined} onClick={() => setCritical(!critical)}>
            Critical path {critical ? 'on' : 'off'}
          </button>
          <span className="sb-plan-chips__spacer" />
          {canEditDependencies(plan) && !phone ? (
            <button
              type="button"
              className="sb-button sb-plan-btn"
              data-testid="plan-edit"
              aria-pressed={editing}
              onClick={() => {
                setEditing(!editing);
                setEditFirst(null);
                if (!editing) setTab('graph');
              }}
            >
              {editing ? '✓ Done editing' : '✎ Edit dependencies'}
            </button>
          ) : null}
          {plan.state === 'running' && !remote ? (
            <button type="button" className="sb-button sb-plan-btn" data-testid="plan-pause" disabled={busy} onClick={() => void act(() => plansApi.pause(plan.id))}>
              ⏸ Pause
            </button>
          ) : null}
          {plan.state === 'paused' && !remote ? (
            <button type="button" className="sb-button sb-plan-btn" data-testid="plan-resume" disabled={busy} onClick={() => void act(() => plansApi.resume(plan.id))}>
              ▶ Resume
            </button>
          ) : null}
          {/* D139: the items whose agent failed start again (those whose account still needs you wait). */}
          {restartableItems(plan).length > 0 ? (
            <button type="button" className="sb-button sb-plan-btn" data-testid="plan-restart-stopped" disabled={busy} onClick={() => void act(async () => (await plansApi.restartStopped(plan.id)).plan)}>
              ↻ Restart stopped steps ({restartableItems(plan).length})
            </button>
          ) : null}
          {plan.state === 'draft' && !remote && plan.items.length > 1 ? (
            <button type="button" className="sb-button sb-plan-btn" data-testid="plan-propose-order" disabled={busy} onClick={() => void proposeOrder()}>
              Propose order
            </button>
          ) : null}
          <PlanDeleteButton plan={plan} onDeleted={() => navigate({ view: 'plans' })} />
          {plan.state === 'draft' && !remote ? (
            <button type="button" className="sb-button sb-plan-btn sb-plan-btn--primary" data-testid="plan-start" disabled={busy || plan.items.length === 0} onClick={() => setOpen('start')}>
              ▶ Start plan
            </button>
          ) : null}
        </div>
        {plan.held && plan.state === 'running' ? (
          <div className="sb-plan-held" data-testid="plan-held">
            New starts held: {plan.held}
          </div>
        ) : null}
        {waitingForRepos.length > 0 ? (
          <div className="sb-plan-held sb-plan-repos" data-testid="plan-repos-waiting">
            <span>
              {waitingForRepos.length} item{waitingForRepos.length === 1 ? '' : 's'}: {PLAN_PICK_REPOS_REASON}.
            </span>
            <button type="button" className="sb-button sb-plan-btn" data-testid="plan-repos-ask" disabled={busy} onClick={() => void askForRepos()}>
              Ask again
            </button>
          </div>
        ) : null}
      </header>
      {error ? (
        <div className="sb-plan-error sb-plan-error--page" data-testid="plan-error">
          {error}
        </div>
      ) : null}

      {plan.external?.system === 'jira' ? (
        <section className="sb-plan-jira" data-testid="plan-jira-section">
          <button type="button" className="sb-button sb-plan-jira__toggle" data-testid="plan-jira-toggle" aria-expanded={jiraOpen} onClick={() => setJiraOpen(!jiraOpen)}>
            {jiraOpen ? '▾' : '▸'} Jira · {plan.external.key}
          </button>
          {jiraOpen ? <PlanJiraPanel planId={plan.id} draft={plan.state === 'draft'} /> : null}
        </section>
      ) : null}

      {plan.activity && plan.activity.length > 0 ? (
        <details className="sb-plan-activity" data-testid="plan-activity">
          <summary>Activity ({plan.activity.length})</summary>
          <ul>
            {plan.activity.map((line, index) => (
              <li key={`${line.at}-${index}`} data-kind={line.kind}>
                <span className="sb-plan-activity__at">{new Date(line.at).toLocaleString()}</span> {line.text}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {!phone ? (
        <div className="sb-plan-tabs" role="tablist">
          {TABS.map((entry) => (
            <button key={entry.id} type="button" role="tab" className="sb-button sb-plan-tab-button" data-testid={`plan-tab-${entry.id}`} aria-selected={view === entry.id} onClick={() => setTab(entry.id)}>
              {entry.label}
            </button>
          ))}
        </div>
      ) : null}

      {editing ? (
        <div className="sb-plan-hint" data-testid="plan-edit-hint">
          <span>{editHint(first, plan.items)}</span>
          <button type="button" className="sb-button sb-plan-btn" data-testid="plan-add-items" onClick={() => setOpen('add')}>
            ＋ Add items from todos
          </button>
        </div>
      ) : null}

      <div className="sb-plan-body">
        {!remote ? <PlanEdgeProposals planId={plan.id} /> : null}
        {view === 'graph' ? (
          <>
            <PlanGraph plan={plan} selectedId={selectedId} critical={critical} editing={editing} editFirst={editFirst} onCard={pickCard} onDetails={(item) => setSelectedId(item.id)} onEdge={removeEdge} />
            <GraphLegend critical={critical} />
          </>
        ) : null}
        {view === 'timeline' ? <PlanTimeline plan={plan} now={now} selectedId={selectedId} onSelect={setSelectedId} /> : null}
        {view === 'list' ? <PlanList plan={plan} selectedId={selectedId} onSelect={setSelectedId} onOpen={openSession} onMerged={() => changed()} /> : null}
        {detail ??
          (phone ? null : (
            <div className="sb-plan-detail sb-plan-detail--empty" data-testid="plan-detail-empty">
              Click a ticket to open its session; ⓘ shows its details here.
            </div>
          ))}
      </div>

      {open === 'start' || open === 'mode' ? (
        <MergeModeDialog
          plan={plan}
          purpose={open === 'start' ? 'start' : 'change'}
          onClose={() => setOpen(null)}
          onDone={(answer) => {
            setOpen(null);
            changed(answer);
          }}
        />
      ) : null}
      {open === 'limits' ? (
        <LimitsDialog
          plan={plan}
          onClose={() => setOpen(null)}
          onDone={(answer) => {
            setOpen(null);
            changed(answer);
          }}
        />
      ) : null}
      {open === 'add' ? (
        <AddItemsDialog
          plan={plan}
          onClose={() => setOpen(null)}
          onDone={(answer) => {
            setOpen(null);
            changed(answer);
          }}
        />
      ) : null}
    </div>
  );
}
