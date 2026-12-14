import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { Folder, NewSessionPrefill, SessionListItem } from '../../../core/api.ts';
import { isChat } from '../../../core/chats.ts';
import { draftField } from '../../../core/drafts.ts';
import type { MachinesView } from '../../../core/peers.ts';
import { folderPickerOptions } from '../../../core/plan-run-folder.ts';
import type { SidebarLayout } from '../../../core/sidebar-layout.ts';
import { TODO_PRIORITY_LABELS } from '../../../core/todos.ts';
import { COORDINATION_OPTIONS, MODE_OPTIONS, PHASE_OPTIONS, WORK_TYPE_OPTIONS, chipGroups, formFromPrefill, formModelOptions, isPlainFolder, isRepoFolder, toggleSolution } from '../../modals/new-session.ts';
import { ApiError, api, machineApi } from '../../api/client.ts';
import { useApi } from '../../api/useApi.ts';
import { useSessionListOf } from '../../api/session-list.ts';
import { AttachmentChips, pasteFiles, useAttachmentDraft, useFileDrop } from '../../components/Attachments.tsx';
import { attachmentsBlocker } from '../../components/attachments.ts';
import { plansApi, refusalText as planRefusal } from '../../plans/api.ts';
import { pageClientId } from '../../pwa/presence.ts';
import { Button, Checkbox, Dialog, Field, Icon, Kbd, Select, Switch, TextArea, useToast } from '../components/index.ts';
import { EVERYONE_WORDS, NEW_WORDS } from '../glossary.ts';
import { EVERYONE_USER_PROFILE_ID } from '../../../core/user-profiles.ts';
import { useUserProfiles } from '../profiles/Profiles.tsx';
import { ModelEffortSelects } from '../shared/ModelEffort.tsx';
import { pickEffort, pickModel, startField } from '../shared/model-effort.ts';
import { useV2Router } from '../nav.tsx';
import { JiraImportDialog } from '../projects/JiraImport.tsx';
import { agentName } from '../shared/agent-line.ts';
import { markRecent } from '../shared/recent.ts';
import { timeAgo } from '../shared/time.ts';
import {
  type AgentForm,
  ESTIMATES,
  NEW_KINDS,
  type DialogKindId,
  type NewKindId,
  ROUTINE_PRESETS,
  type SheetState,
  agentBody,
  agentProblems,
  chatBody,
  conversationProblems,
  estimateLabel,
  opensDialog,
  foldersByRecent,
  parseSteps,
  projectProblems,
  routineBody,
  routineProblems,
  type SheetKindId,
  sheetDraft,
  sheetFromDraft,
  sheetFromRequest,
  sheetHasText,
  stepIndex,
  taskBody,
  taskProblems,
} from './new-model.ts';
import './new.css';

const W = NEW_WORDS;

/** What opened the sheet. */
export interface SheetRequest {
  readonly kind: SheetKindId;
  readonly text?: string;
  readonly prefill?: NewSessionPrefill;
  readonly machine?: string | null;
}

/** A readable line for a refused call. */
function refusal(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { message?: unknown } | null;
    if (body && typeof body.message === 'string' && body.message !== '') return body.message;
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Open agents that can own tasks, routines and projects (not conversations, not closed). */
function workingAgents(sessions: readonly SessionListItem[] | null): SessionListItem[] {
  return (sessions ?? []).filter((session) => !isChat(session) && !session.closedAt);
}

function agentOptions(sessions: readonly SessionListItem[]) {
  return [{ value: '', label: '—' }, ...sessions.map((session) => ({ value: session.id, label: `${agentName(session)}${session.machine ? ` · ${session.machine.name}` : ''}` }))];
}

function Label({ children, htmlFor }: { readonly children: ReactNode; readonly htmlFor?: string }) {
  return htmlFor ? (
    <label className="v2-new-label" htmlFor={htmlFor}>
      {children}
    </label>
  ) : (
    <span className="v2-new-label">{children}</span>
  );
}

/**
 * D131 · lane R · the + New sheet's body (the prototype's `#m-new`): the kinds,
 * the form of the chosen kind, Save as draft and the start button. Mounted while
 * open; `request` is what opened it.
 */
export function NewSheetBody({ request, onClose, onDialog }: { readonly request: SheetRequest; readonly onClose: () => void; readonly onDialog: (kind: DialogKindId) => void }) {
  const toast = useToast();
  const { navigate, route } = useV2Router();
  const fromRequest = (request.text ?? '') !== '' || request.prefill !== undefined;
  const [sheet, setSheet] = useState<SheetState>(() => sheetFromRequest(request.kind, request.text, request.prefill ? formFromPrefill(request.prefill) : null, request.machine));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [hadDraft, setHadDraft] = useState(false);
  const [jiraOpen, setJiraOpen] = useState(false);
  // D193: an agent or conversation for Everyone (every profile shares it) instead of this browser's profile.
  const [forEveryone, setForEveryone] = useState(false);
  const { view: profilesView } = useUserProfiles();
  const myProfile = profilesView?.profiles.find((profile) => profile.id === profilesView.activeId) ?? null;
  const share = forEveryone && myProfile !== null ? ({ userProfileId: EVERYONE_USER_PROFILE_ID } as const) : {};
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // D88: this computer's `new-session` draft comes back when the sheet opens plain (no text, no prefill)
  // for the default kind or the draft's own kind.
  useEffect(() => {
    if (fromRequest) return undefined;
    let live = true;
    api
      .machineDrafts()
      .then((drafts) => {
        const saved = drafts.find((draft) => draft.field === draftField.newSession);
        const value = saved?.value as { form?: Readonly<Record<string, unknown>> } | undefined;
        if (!live || !value?.form) return;
        const restored = sheetFromDraft(value.form);
        if (!sheetHasText(restored)) return;
        if (request.kind !== 'agent' && restored.kind !== request.kind) return;
        setSheet((current) => ({ ...restored, agent: { ...restored.agent, machine: current.agent.machine } }));
        setHadDraft(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const kind = sheet.kind;
  const agent = sheet.agent;
  const machine = agent.machine;
  const setAgent = (patch: Partial<AgentForm>): void => setSheet((s) => ({ ...s, agent: { ...s.agent, ...patch } }));
  const patch = <K extends 'task' | 'routine' | 'project'>(key: K, value: Partial<SheetState[K]>): void => setSheet((s) => ({ ...s, [key]: { ...s[key], ...value } }));
  const setForm = (patch: Partial<AgentForm['form']>): void => setSheet((s) => ({ ...s, agent: { ...s.agent, form: { ...s.agent.form, ...patch } } }));

  // Data.
  const machines = useApi((): Promise<MachinesView | null> => api.machines().catch(() => null), []);
  const folders = useApi((): Promise<Folder[]> => machineApi(machine).savedFolders().catch(() => []), [machine]);
  const sessions = useSessionListOf();
  const layout = useApi((): Promise<SidebarLayout | null> => api.sidebarLayout().catch(() => null), []);
  const clis = useApi(() => machineApi(machine).clis().catch(() => null), [machine]);
  const accounts = useApi(() => machineApi(machine).accounts().catch(() => null), [machine]);
  const provider = agent.form.provider ?? clis.data?.default ?? 'claude';
  const models = useApi(() => machineApi(machine).models(provider).catch(() => null), [machine, provider]);

  const sortedFolders = useMemo(() => foldersByRecent(folders.data ?? []), [folders.data]);
  // The form's folder: its own while it is listed, else the default, else the most recent.
  const folderId = agent.form.folder && sortedFolders.some((f) => f.id === agent.form.folder) ? agent.form.folder : ((sortedFolders.find((f) => f.isDefault) ?? sortedFolders[0])?.id ?? null);
  const folder = sortedFolders.find((f) => f.id === folderId) ?? null;
  const askQuestions = agent.askQuestions && folder !== null && !isRepoFolder(folder) && !isPlainFolder(folder);
  const solutions = useApi(() => (askQuestions && folderId ? machineApi(machine).solutions(folderId).catch(() => null) : Promise.resolve(null)), [askQuestions, folderId, machine]);
  const agents = workingAgents(sessions.data);
  const currentAgent = route.area === 'agent' ? route.id : null;
  const defaultAgent = agents.find((s) => s.id === currentAgent)?.id ?? agents[0]?.id ?? '';
  const peerList = machines.data?.machines ?? [];
  const chosenPeer = peerList.find((m) => m.id === machine) ?? null;
  const machineOffline = chosenPeer !== null && chosenPeer.state === 'offline';
  const takenNames = (sessions.data ?? []).filter((s) => (s.machine?.id ?? null) === machine).map((s) => s.name);
  const offered = models.data?.options ?? clis.data?.clis.find((c) => c.provider === provider)?.models ?? null;
  // The engine's models (its reported list, else the CLI overview's) and its last choice (D42).
  const modelSettings = models.data ?? (offered ? { options: offered, last: null } : null);
  const modelField = startField(agent.form.model, modelSettings, !models.loading, provider);
  const modelOptions = formModelOptions(modelSettings, provider);
  const chosenModel = { model: modelField.model === 'default' ? null : modelField.model, effort: modelField.effort === '' ? null : modelField.effort };

  const attach = useAttachmentDraft();
  const drop = useFileDrop(attach.add);

  // The pickers that hold an agent start on the one on screen (or the most recent).
  const task = { ...sheet.task, agent: sheet.task.agent || defaultAgent };
  const routine = { ...sheet.routine, agent: sheet.routine.agent || defaultAgent };
  const project = { ...sheet.project, owner: sheet.project.owner || defaultAgent };

  const formAgent: AgentForm = { ...agent, form: { ...agent.form, folder: folderId }, askQuestions };
  const problems = (() => {
    switch (kind) {
      case 'agent': {
        const list = agentProblems(formAgent, folder, takenNames, machineOffline);
        const blocker = attachmentsBlocker(attach.items);
        return blocker ? [...list, W.errors.attachments] : list;
      }
      case 'conversation':
        return conversationProblems(agent);
      case 'task':
        return Object.values(taskProblems(task));
      case 'routine':
        return Object.values(routineProblems(routine));
      case 'project':
        return Object.values(projectProblems(project));
    }
  })();
  const fieldError = (message: string | undefined): string | null => (tried && message ? message : null);

  const clearDraft = (): void => {
    if (hadDraft) void api.deleteMachineDraft(draftField.newSession).catch(() => undefined);
  };

  const finish = (text: string, go: string | null, showLabel?: string): void => {
    clearDraft();
    onClose();
    if (go && !showLabel) navigate(go);
    toast(showLabel && go ? { text, undo: () => navigate(go), actionLabel: showLabel } : { text });
  };

  const submit = async (): Promise<void> => {
    setTried(true);
    if (problems.length > 0 || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      switch (kind) {
        case 'agent': {
          const ids = attach.items.length > 0 ? await attach.uploadAll((body) => machineApi(machine).uploadAttachment(body)) : [];
          const body = agentBody(formAgent, folder, takenNames, modelSettings, provider);
          const session = await machineApi(machine).createSession({ ...body, ...(ids.length > 0 ? { attachments: ids } : {}), ...share });
          // Its first message was sent: Recent lists it (opening an agent alone does not).
          markRecent(session.id);
          if (agent.sidebarFolder && machine === null) await api.placeSidebarSession({ sessionId: session.id, place: 'folder', folderId: agent.sidebarFolder }).catch(() => undefined);
          finish(W.started(agentName(session)), `/agents/${encodeURIComponent(session.id)}`);
          break;
        }
        case 'conversation': {
          const ids = attach.items.length > 0 ? await attach.uploadAll((body) => machineApi(null).uploadAttachment(body)) : [];
          const chat = await api.createChat({ ...chatBody(agent, modelSettings, provider, ids), ...share });
          markRecent(chat.id);
          finish(W.started(agentName(chat)), `/agents/${encodeURIComponent(chat.id)}`);
          break;
        }
        case 'task': {
          await api.addTodo(task.agent, taskBody(task));
          const owner = agents.find((s) => s.id === task.agent);
          finish(W.taskAdded(task.title.trim(), owner ? agentName(owner) : ''), '/tasks', W.show);
          break;
        }
        case 'routine': {
          await api.createLoop(routine.agent, routineBody(routine));
          const owner = agents.find((s) => s.id === routine.agent);
          finish(W.routineMade(owner ? agentName(owner) : ''), '/routines', W.show);
          break;
        }
        case 'project': {
          const plan = await plansApi.create({ sourceSessionId: project.owner, title: project.title.trim(), targetBranch: null });
          const steps = parseSteps(project.steps);
          const ids: string[] = [];
          for (const [index, step] of steps.entries()) {
            const after = step.after ? stepIndex(steps, index, step.after) : -1;
            const answer = await plansApi.addItem(plan.id, { todo: { title: step.title, description: null, plan: 'No plan', priority: 'medium', estimateMinutes: null }, ...(after >= 0 && ids[after] ? { after: [ids[after]] } : {}) });
            ids.push(answer.itemId);
          }
          finish(W.projectMade(plan.title), `/projects/${encodeURIComponent(plan.id)}`);
          break;
        }
      }
    } catch (error) {
      setFailure(kind === 'project' ? planRefusal(error) : refusal(error));
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = async (): Promise<void> => {
    try {
      await api.putMachineDraft(draftField.newSession, { value: sheetDraft({ ...sheet, agent: formAgent }), client: pageClientId() });
      onClose();
      toast({ text: W.draftSaved });
    } catch (error) {
      setFailure(refusal(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const look = W.kinds[kind];
  const canDraft = sheetHasText({ ...sheet, agent: formAgent });
  const footer = (
    <>
      <Button variant="ghost" onClick={() => void saveDraft()} disabled={!canDraft || busy} title={canDraft ? undefined : W.errors.message} data-testid="v2-new-draft">
        {W.saveDraft}
      </Button>
      {hadDraft ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="v2-new-clear-draft"
          onClick={() => {
            clearDraft();
            setHadDraft(false);
            setSheet(sheetFromRequest(kind, undefined, null, machine));
          }}
        >
          {W.clearDraft}
        </Button>
      ) : null}
      <span className="v2-grow" />
      {failure ? (
        <span className="v2-new-failure" role="alert" data-testid="v2-new-failure">
          {failure}
        </span>
      ) : tried && problems.length > 0 ? (
        <span className="v2-new-failure" role="alert" data-testid="v2-new-problems">
          {problems[0]}
        </span>
      ) : (
        <Kbd className="v2-new-kbd">⌘↩</Kbd>
      )}
      <Button onClick={onClose}>{W.cancel}</Button>
      <Button variant="primary" icon={look.icon} onClick={() => void submit()} disabled={busy} data-testid="v2-new-go">
        {busy ? W.working : look.go}
      </Button>
    </>
  );

  return (
    <Dialog
      open
      onClose={onClose}
      testId="v2-new-sheet"
      icon="plus"
      width={760}
      title={
        <span className="v2-new-title">
          {W.title}
          <span className="v2-muted">{W.sub}</span>
        </span>
      }
      footer={footer}
    >
      <div ref={bodyRef} className="v2-new" data-kind={kind} onKeyDown={onKeyDown}>
        {hadDraft ? (
          <p className="v2-new-note" data-testid="v2-new-restored">
            <Icon name="edit" size="s" /> {W.draftRestored}
          </p>
        ) : null}
        <div className="v2-new-types" role="group" aria-label={W.whatToStart}>
          {NEW_KINDS.map((id) => (
            <button
              key={id}
              type="button"
              className="v2-new-type"
              aria-pressed={id === kind}
              data-kind={id}
              data-testid={`v2-new-kind-${id}`}
              onClick={() => {
                // Teammate and Crew are the Crews dialogs (lane P's): the sheet hands over to them.
                if (opensDialog(id)) {
                  onDialog(id);
                  return;
                }
                setSheet((s) => ({ ...s, kind: id }));
                setTried(false);
                setFailure(null);
              }}
            >
              <Icon name={W.kinds[id].icon} />
              <b>{W.kinds[id].label}</b>
              <small>{W.kinds[id].sub}</small>
            </button>
          ))}
        </div>

        {kind === 'agent' ? (
          <>
            <Label>{W.whichFolder}</Label>
            {sortedFolders.length === 0 && !folders.loading ? <p className="v2-muted">{W.noFolders}</p> : null}
            <div className="v2-new-folders" role="radiogroup" aria-label={W.whichFolder}>
              {sortedFolders.map((f) => (
                <button key={f.id} type="button" role="radio" className="v2-new-folder" aria-checked={f.id === folderId} aria-pressed={f.id === folderId} data-testid="v2-new-folder" data-folder={f.displayName} onClick={() => setForm({ folder: f.id })}>
                  <Icon name="folder" />
                  <span>
                    {f.displayName}
                    <small>{f.lastUsedAt ? W.usedAgo(timeAgo(f.lastUsedAt)) : W.neverUsed}</small>
                  </span>
                </button>
              ))}
            </div>
            {fieldError(folder === null ? W.errors.folder : undefined) ? <div className="v2-field-error">{W.errors.folder}</div> : null}
          </>
        ) : null}

        {kind === 'agent' || kind === 'conversation' ? (
          <div className="v2-new-message" {...drop.handlers} data-dragging={drop.dragging ? 'true' : undefined}>
            <TextArea
              label={W.whatToDo}
              placeholder={W.whatToDoPlaceholder}
              value={agent.form.task}
              data-autofocus=""
              data-testid="v2-new-message"
              rows={4}
              onPaste={pasteFiles(attach.add)}
              onChange={(event) => setForm({ task: event.currentTarget.value })}
              error={fieldError(agent.form.task.trim() === '' ? W.errors.message : undefined)}
            />
            <div className="v2-row v2-new-attach">
              <Button
                variant="ghost"
                size="sm"
                icon="clip"
                data-testid="v2-new-attach"
                onClick={() => {
                  const input = document.createElement('input');
                  input.type = 'file';
                  input.multiple = true;
                  input.addEventListener('change', () => {
                    const files = Array.from(input.files ?? []);
                    if (files.length > 0) attach.add(files);
                  });
                  input.click();
                }}
              >
                {W.attach}
              </Button>
              <AttachmentChips items={attach.items} notice={attach.notice} onRemove={attach.remove} />
            </div>
          </div>
        ) : null}

        {kind === 'agent' || kind === 'conversation' ? (
          <div className="v2-new-choices">
            <ModelEffortSelects
              field={modelField}
              testId="v2-new"
              onModel={(value) => setForm({ model: pickModel(chosenModel, modelOptions, value) })}
              onEffort={(value) => setForm({ model: pickEffort(chosenModel, value) })}
            />
            {kind === 'agent' && peerList.length > 0 ? (
              <div>
                <Label>{W.computer}</Label>
                <div className="v2-seg" role="group" aria-label={W.computer} data-testid="v2-new-computer">
                  <button type="button" aria-pressed={machine === null} onClick={() => setAgent({ machine: null, form: { ...agent.form, folder: null } })}>
                    <Icon name="laptop" size="s" />
                    {machines.data?.self.name ?? 'This computer'}
                  </button>
                  {peerList.map((peer) => {
                    const offline = peer.state === 'offline';
                    return (
                      <button
                        key={peer.id}
                        type="button"
                        aria-pressed={machine === peer.id}
                        disabled={offline}
                        title={offline ? W.offlineWhy(peer.name) : undefined}
                        data-machine={peer.id}
                        onClick={() => setAgent({ machine: peer.id, form: { ...agent.form, folder: null } })}
                      >
                        <Icon name={offline ? 'offline' : 'desktop'} size="s" />
                        {offline ? `${peer.name} · ${W.offlineSuffix}` : peer.name}
                      </button>
                    );
                  })}
                </div>
                {peerList.some((p) => p.state === 'offline') ? <div className="v2-field-hint">{W.offlineWhy(peerList.find((p) => p.state === 'offline')?.name ?? '')}</div> : null}
              </div>
            ) : null}
            {/* D193: for me (this browser's profile) or for Everyone (every profile shares it). */}
            {myProfile ? (
              <div>
                <Label>{EVERYONE_WORDS.startFor}</Label>
                <div className="v2-seg" role="group" aria-label={EVERYONE_WORDS.startFor} data-testid="v2-new-for" data-tour="v2-new-for">
                  <button type="button" aria-pressed={!forEveryone} onClick={() => setForEveryone(false)} data-testid="v2-new-for-me">
                    <Icon name="dot" size="s" />
                    {EVERYONE_WORDS.startForMine(myProfile.name)}
                  </button>
                  <button type="button" aria-pressed={forEveryone} onClick={() => setForEveryone(true)} data-testid="v2-new-for-everyone">
                    <Icon name="share" size="s" />
                    {EVERYONE_WORDS.name}
                  </button>
                </div>
                {forEveryone ? <div className="v2-field-hint">{EVERYONE_WORDS.startForHint}</div> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {kind === 'agent' ? (
          <>
            <div className="v2-row v2-new-switch-row">
              <Switch label={W.separateCopy} checked={agent.form.worktrees && !isPlainFolder(folder)} disabled={isPlainFolder(folder)} onChange={(worktrees) => setForm({ worktrees })} testId="v2-new-copy" />
              <span>
                {W.separateCopy} <span className="v2-muted">· {isPlainFolder(folder) ? W.separateCopyPlain : W.separateCopyNote}</span>
              </span>
            </div>
            {layout.data && layout.data.folders.length > 0 ? (
              <div className="v2-row v2-new-put">
                <Icon name="folder" size="s" />
                <Select
                  label={W.putItIn}
                  value={agent.sidebarFolder}
                  onChange={(event) => setAgent({ sidebarFolder: event.currentTarget.value })}
                  options={[{ value: '', label: W.notInFolder }, ...folderPickerOptions(layout.data).map((f) => ({ value: f.value, label: f.label }))]}
                  data-testid="v2-new-put"
                  disabled={machine !== null}
                />
              </div>
            ) : null}
            <details className="v2-new-adv" data-testid="v2-new-advanced">
              <summary>
                <Icon name="chev" size="s" />
                {W.advanced}
                <span className="v2-muted">{W.advancedNote}</span>
              </summary>
              <div className="v2-new-grid">
                <Field label={W.titleField} placeholder={W.titlePlaceholder} value={agent.form.name} onChange={(event) => setForm({ name: event.currentTarget.value })} data-testid="v2-new-title" />
                <Field label={W.branch} placeholder={W.branchPlaceholder} value={agent.form.branch ?? ''} onChange={(event) => setForm({ branch: event.currentTarget.value === '' ? null : event.currentTarget.value })} disabled={!agent.form.worktrees || isPlainFolder(folder)} />
                <Select
                  label={W.engine}
                  value={provider}
                  onChange={(event) => setForm({ provider: event.currentTarget.value as typeof provider, profileId: null, model: null })}
                  options={(clis.data?.clis ?? [{ provider: 'claude', label: 'Claude Code', available: true, reason: null }]).map((cli) => ({ value: cli.provider, label: cli.available ? cli.label : `${cli.label} · ${cli.reason ?? 'unavailable'}`, disabled: !cli.available }))}
                />
                <Select
                  label={W.account}
                  value={agent.form.profileId ?? ''}
                  onChange={(event) => setForm({ profileId: event.currentTarget.value === '' ? null : event.currentTarget.value })}
                  options={[{ value: '', label: W.accountAuto }, ...(accounts.data?.profiles ?? []).filter((p) => p.cli === provider && p.enabled).map((p) => ({ value: p.id, label: p.needsYou ? `${p.name} (needs you)` : p.exhausted ? `${p.name} (out of usage)` : p.name }))]}
                />
                {/* D139: an account that needs the developer can be picked on purpose, with a warning. */}
                {(() => {
                  const picked = (accounts.data?.profiles ?? []).find((p) => p.id === agent.form.profileId);
                  return picked?.needsYou ? (
                    <p className="v2-field-error" role="note" data-testid="v2-new-account-needs-you">
                      {picked.name} needs you: {picked.needsYou.text} The agent may stop at once until that is done.
                    </p>
                  ) : null;
                })()}
                <div className="v2-row v2-new-switch-row">
                  <Switch label={W.ultracode} checked={agent.form.ultracode} onChange={(ultracode) => setForm({ ultracode })} />
                  <span>
                    {W.ultracode} <span className="v2-muted">· {W.ultracodeNote}</span>
                  </span>
                </div>
              </div>
              {folder && !isRepoFolder(folder) && !isPlainFolder(folder) ? (
                <>
                  <div className="v2-row v2-new-switch-row">
                    <Switch label={W.askQuestions} checked={agent.askQuestions} onChange={(on) => setAgent({ askQuestions: on })} testId="v2-new-questions" />
                    <span>
                      {W.askQuestions} <span className="v2-muted">· {W.askQuestionsNote}</span>
                    </span>
                  </div>
                  {askQuestions ? (
                    <div className="v2-new-grid">
                      <Select label={W.workType} value={agent.form.workType} onChange={(event) => setForm({ workType: event.currentTarget.value as typeof agent.form.workType })} options={WORK_TYPE_OPTIONS.map(([value, label]) => ({ value, label }))} />
                      <Select label={W.mode} value={agent.form.mode} onChange={(event) => setForm({ mode: event.currentTarget.value as typeof agent.form.mode })} options={MODE_OPTIONS.map(([value, label]) => ({ value, label }))} />
                      <Select label={W.phase} value={agent.form.phase} onChange={(event) => setForm({ phase: event.currentTarget.value as typeof agent.form.phase })} options={PHASE_OPTIONS.map(([value, label]) => ({ value, label }))} />
                      <Select label={W.coordination} value={agent.form.coordination} onChange={(event) => setForm({ coordination: event.currentTarget.value as typeof agent.form.coordination })} options={COORDINATION_OPTIONS.map(([value, label]) => ({ value, label }))} />
                      <div className="v2-new-span">
                        <Label>{W.codeProjects}</Label>
                        <div className="v2-new-chips">
                          {chipGroups(solutions.data ?? null, agent.form.solutions).flatMap((group) =>
                            group.chips.map((chip) => (
                              <button key={chip.value} type="button" className="v2-new-chip" aria-pressed={chip.selected} disabled={chip.locked} onClick={() => setForm({ solutions: toggleSolution(agent.form.solutions, chip.value) })}>
                                {chip.label}
                              </button>
                            )),
                          )}
                        </div>
                        <div className="v2-field-hint">{W.codeProjectsNote}</div>
                      </div>
                    </div>
                  ) : null}
                </>
              ) : null}
            </details>
          </>
        ) : null}

        {kind === 'conversation' ? <p className="v2-new-note">{W.convNote}</p> : null}

        {kind === 'task' ? (
          <>
            <Field label={W.task} value={task.title} data-autofocus="" data-testid="v2-new-task-title" onChange={(event) => patch('task', { title: event.currentTarget.value })} error={fieldError(taskProblems(task).title)} />
            <div className="v2-new-grid">
              <Select label={W.priority} value={task.priority} onChange={(event) => patch('task', { priority: event.currentTarget.value as typeof task.priority })} options={(['urgent', 'high', 'medium', 'low'] as const).map((p) => ({ value: p, label: TODO_PRIORITY_LABELS[p] }))} />
              <Select label={W.estimate} value={task.estimate === null ? '' : String(task.estimate)} onChange={(event) => patch('task', { estimate: event.currentTarget.value === '' ? null : Number(event.currentTarget.value) })} options={ESTIMATES.map((m) => ({ value: m === null ? '' : String(m), label: estimateLabel(m) }))} />
            </div>
            <TextArea label={W.taskDescription} rows={3} value={task.description} onChange={(event) => patch('task', { description: event.currentTarget.value })} data-testid="v2-new-task-description" />
            <TextArea
              label={
                <>
                  {W.taskPlan} <span className="v2-muted">{W.taskPlanNote}</span>
                </>
              }
              rows={3}
              value={task.plan}
              onChange={(event) => patch('task', { plan: event.currentTarget.value })}
            />
            <Select label={W.forAgent} hint={agents.length === 0 ? W.noAgents : W.forAgentNote} value={task.agent} onChange={(event) => patch('task', { agent: event.currentTarget.value })} options={agentOptions(agents)} error={fieldError(taskProblems(task).agent)} data-testid="v2-new-task-agent" />
          </>
        ) : null}

        {kind === 'project' ? (
          <>
            <Field label={W.projectName} value={project.title} data-autofocus="" data-testid="v2-new-project-title" onChange={(event) => patch('project', { title: event.currentTarget.value })} error={fieldError(projectProblems(project).title)} />
            <Select label={W.projectOwner} hint={agents.length === 0 ? W.noAgents : W.projectOwnerNote} value={project.owner} onChange={(event) => patch('project', { owner: event.currentTarget.value })} options={agentOptions(agents)} error={fieldError(projectProblems(project).owner)} />
            <div className="v2-row v2-new-jira">
              <Button icon="jira" onClick={() => setJiraOpen(true)} data-testid="v2-new-jira" data-tour="v2-new-jira">
                {W.importJira}
              </Button>
              <span className="v2-muted">{W.orWriteSteps}</span>
            </div>
            <TextArea label={W.projectSteps} hint={W.projectStepsNote} rows={4} value={project.steps} onChange={(event) => patch('project', { steps: event.currentTarget.value })} error={fieldError(projectProblems(project).steps)} data-testid="v2-new-project-steps" />
            {jiraOpen ? (
              <JiraImportDialog
                onClose={() => setJiraOpen(false)}
                onImported={(plan) => {
                  setJiraOpen(false);
                  finish(W.projectMade(plan.title), `/projects/${encodeURIComponent(plan.id)}`);
                }}
              />
            ) : null}
          </>
        ) : null}

        {kind === 'routine' ? (
          <>
            <Field label={W.routineWhat} value={routine.prompt} data-autofocus="" data-testid="v2-new-routine-prompt" onChange={(event) => patch('routine', { prompt: event.currentTarget.value })} error={fieldError(routineProblems(routine).prompt)} />
            <div className="v2-new-grid">
              <Select label={W.routineHow} value={routine.preset} onChange={(event) => patch('routine', { preset: event.currentTarget.value })} options={ROUTINE_PRESETS.map((p) => ({ value: p.id, label: p.label }))} data-testid="v2-new-routine-how" />
              <Select
                label={W.routineAgent}
                hint={(() => {
                  const owner = agents.find((s) => s.id === routine.agent);
                  return owner ? W.routineOn(owner.machine?.name ?? machines.data?.self.name ?? 'this computer') : agents.length === 0 ? W.noAgents : undefined;
                })()}
                value={routine.agent}
                onChange={(event) => patch('routine', { agent: event.currentTarget.value })}
                options={agentOptions(agents)}
                error={fieldError(routineProblems(routine).agent)}
                data-testid="v2-new-routine-agent"
              />
            </div>
            {routine.preset === 'custom' ? <Field label={W.routineCron} value={routine.cron} placeholder="0 8 * * 1-5" onChange={(event) => patch('routine', { cron: event.currentTarget.value })} error={fieldError(routineProblems(routine).cron)} /> : null}
            <p className="v2-new-note">{W.routineNote}</p>
          </>
        ) : null}

      </div>
    </Dialog>
  );
}
