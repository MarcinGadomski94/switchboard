import { useEffect, useState } from 'react';
import type { PluginCatalog, PluginPreview, PluginsView } from '../../../core/plugins.ts';
import { ApiError, api } from '../../api/client.ts';
import { useApi } from '../../api/useApi.ts';
import { Button, Card, Checkbox, Chip, Field, useToast } from '../components/index.ts';
import { PLUGIN_WORDS as W } from '../glossary.ts';
import { type PluginRowModel, addFormErrors, canInstall, pluginRows } from './plugins-model.ts';

/** How often the page reads the status again while it is open (installs run in the background). */
const POLL_MS = 3_000;

function errorText(error: unknown): string {
  const body = error instanceof ApiError ? (error.body as { message?: unknown } | null) : null;
  return typeof body?.message === 'string' && body.message ? body.message : error instanceof Error ? error.message : String(error);
}

/**
 * D194 · Settings › Plugins (`docs/plugins.md`): the plugins installed everywhere (every
 * signed-in Claude Code account here and on every paired computer), each with "installed
 * on N of M accounts" per computer, its errors and Retry, a command to approve again, and
 * Remove (uninstalled everywhere); Add a plugin (a marketplace, its plugins, what one
 * contains and the install-time command to approve, then Install everywhere); and the
 * plugins installed by hand on one account here, with Add everywhere.
 */
export function PluginsSection() {
  const state = useApi(api.plugins);
  const view = state.data as PluginsView | null;
  useEffect(() => {
    const timer = setInterval(() => state.reload(), POLL_MS);
    return () => clearInterval(timer);
  }, []);
  const reload = (): void => state.reload();
  return (
    <section className="v2-set-stack" data-testid="v2-set-plugins">
      <p className="v2-muted">{W.intro}</p>
      {view?.changedAt ? (
        <p className="v2-plugin-notice" role="status" data-testid="v2-plugin-notice">
          {W.restartNotice}
        </p>
      ) : null}
      <PluginList view={view} onChange={reload} />
      <AddPlugin onAdded={reload} />
      {view && view.extras.length > 0 ? <Extras view={view} onChange={reload} /> : null}
    </section>
  );
}

function PluginList({ view, onChange }: { readonly view: PluginsView | null; readonly onChange: () => void }) {
  const rows = view ? pluginRows(view) : [];
  const toast = useToast();
  const retry = (): void => {
    void api.retryPlugins().then(onChange, (error: unknown) => toast({ text: errorText(error), tone: 'error' }));
  };
  return (
    <Card pad className="v2-set-card" data-testid="v2-plugin-list" data-tour="v2-plugins-list">
      <div className="v2-set-card-h">
        <h3 className="v2-grow">{W.listTitle}</h3>
        {rows.some((r) => r.failed) ? (
          <Button size="sm" icon="refresh" onClick={retry} data-testid="v2-plugin-retry">
            {W.retry}
          </Button>
        ) : null}
      </div>
      {view && rows.length === 0 ? <p className="v2-muted v2-set-small">{W.none}</p> : null}
      {rows.map((row) => (
        <PluginRow key={row.key} row={row} onChange={onChange} />
      ))}
    </Card>
  );
}

function PluginRow({ row, onChange }: { readonly row: PluginRowModel; readonly onChange: () => void }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = (): void => {
    setBusy(true);
    api
      .removePlugin(row.id)
      .then(
        () => toast({ text: W.removed(row.id) }),
        (error: unknown) => toast({ text: errorText(error), tone: 'error' }),
      )
      .finally(() => {
        setBusy(false);
        setConfirm(false);
        onChange();
      });
  };
  const approve = (): void => {
    if (!row.approveAgain) return;
    setBusy(true);
    api
      .approvePlugin(row.id, row.approveAgain.sha256, row.approveAgain.command)
      .then(
        () => toast({ text: W.approved }),
        (error: unknown) => toast({ text: errorText(error), tone: 'error' }),
      )
      .finally(() => {
        setBusy(false);
        onChange();
      });
  };
  return (
    <div className="v2-plugin-row" data-testid="v2-plugin-row" data-id={row.id}>
      <div className="v2-set-row">
        <div className="v2-grow">
          <b>{row.id}</b> <span className="v2-muted v2-set-small">{row.from}</span>
          {row.approved ? <div className="v2-muted v2-set-small">{row.approved}</div> : null}
        </div>
        {confirm ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
              {W.cancel}
            </Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={remove} data-testid="v2-plugin-remove-confirm">
              {W.removeEverywhere}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" icon="trash" disabled={busy} onClick={() => setConfirm(true)} data-testid="v2-plugin-remove">
            {W.remove}
          </Button>
        )}
      </div>
      <ul className="v2-plugin-machines">
        {row.machines.map((machine) => (
          <li key={machine.key} data-testid="v2-plugin-machine" data-machine={machine.key}>
            <Chip tone={machine.tone} size="s">
              {machine.name}
            </Chip>{' '}
            <span data-testid="v2-plugin-machine-label">{machine.label}</span>
            {machine.problems.length > 0 ? (
              <ul className="v2-plugin-problems">
                {machine.problems.map((problem) => (
                  <li key={`${machine.key}-${problem.profileId}`} data-testid="v2-plugin-problem" data-state={problem.state}>
                    <b>{problem.account}</b>: {problem.state === 'needs-approval' ? W.needsApproval : W.failed}
                    {problem.error ? <span className="v2-muted"> · {problem.error}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {row.approveAgain ? (
        <div className="v2-plugin-command" data-testid="v2-plugin-approve-again-box">
          <b>{W.needsApproval}</b>
          <pre>{row.approveAgain.command}</pre>
          <div className="v2-muted v2-set-small">
            {W.checksum}: <code>{row.approveAgain.sha256}</code>
          </div>
          <Button size="sm" disabled={busy} onClick={approve} data-testid="v2-plugin-approve-again">
            {W.approveAgain}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function AddPlugin({ onAdded }: { readonly onAdded: () => void }) {
  const toast = useToast();
  const [source, setSource] = useState('');
  const [id, setId] = useState('');
  const [catalog, setCatalog] = useState<PluginCatalog | null>(null);
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState<'browse' | 'look' | 'add' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errors = addFormErrors(source, id);
  const trimmedSource = source.trim() === '' ? null : source.trim();

  const browse = (): void => {
    setBusy('browse');
    setError(null);
    setCatalog(null);
    api
      .pluginCatalog(source.trim())
      .then(setCatalog, (caught: unknown) => setError(errorText(caught)))
      .finally(() => setBusy(null));
  };
  const look = (pluginId: string): void => {
    setId(pluginId);
    setBusy('look');
    setError(null);
    setPreview(null);
    setApproved(false);
    api
      .pluginPreview(pluginId, trimmedSource)
      .then(setPreview, (caught: unknown) => setError(errorText(caught)))
      .finally(() => setBusy(null));
  };
  const install = (): void => {
    if (!preview) return;
    setBusy('add');
    setError(null);
    api
      .addPlugin({ id: preview.id, source: preview.marketplace.source, approvedSha: preview.command?.sha256 ?? null, approvedCommand: preview.command?.command ?? null })
      .then(
        () => {
          toast({ text: W.added(preview.id) });
          setPreview(null);
          setCatalog(null);
          setId('');
          setSource('');
          onAdded();
        },
        (caught: unknown) => setError(errorText(caught)),
      )
      .finally(() => setBusy(null));
  };

  return (
    <Card pad className="v2-set-card" data-testid="v2-plugin-add" data-tour="v2-plugins-add">
      <h3>{W.addTitle}</h3>
      <div className="v2-set-actions">
        <div className="v2-grow">
          <Field label={W.source} value={source} placeholder="owner/repo" hint={W.sourceHint} error={errors.source} onChange={(event) => setSource(event.currentTarget.value)} data-testid="v2-plugin-source" />
        </div>
        <Button disabled={busy !== null || source.trim() === '' || errors.source !== null} onClick={browse} data-testid="v2-plugin-browse">
          {busy === 'browse' ? W.looking : W.showPlugins}
        </Button>
      </div>
      {catalog ? (
        <div className="v2-plugin-catalog" data-testid="v2-plugin-catalog">
          <b>{W.pick}</b>
          {catalog.plugins.length === 0 ? <p className="v2-muted v2-set-small">{W.pickNone}</p> : null}
          <ul>
            {catalog.plugins.map((plugin) => (
              <li key={plugin.id}>
                <Button size="sm" variant={id === plugin.id ? 'primary' : 'ghost'} disabled={busy !== null} onClick={() => look(plugin.id)} data-testid="v2-plugin-option" data-id={plugin.id}>
                  {plugin.id}
                </Button>{' '}
                <span className="v2-muted v2-set-small">{plugin.description}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="v2-set-actions">
        <div className="v2-grow">
          <Field label={W.id} value={id} placeholder="name@marketplace" hint={W.idHint} error={errors.id} onChange={(event) => setId(event.currentTarget.value)} data-testid="v2-plugin-id" />
        </div>
        <Button disabled={busy !== null || id.trim() === '' || errors.id !== null || errors.source !== null} onClick={() => look(id.trim())} data-testid="v2-plugin-look">
          {busy === 'look' ? W.looking : W.look}
        </Button>
      </div>
      {preview ? (
        <div className="v2-plugin-preview" data-testid="v2-plugin-preview">
          <b>{preview.id}</b> {preview.description ? <span className="v2-muted">{preview.description}</span> : null}
          {preview.error ? (
            <p className="v2-field-error" role="alert" data-testid="v2-plugin-preview-error">
              {preview.error}
            </p>
          ) : (
            <>
              <h4>{W.contents}</h4>
              {preview.details ? <pre data-testid="v2-plugin-details">{preview.details}</pre> : <p className="v2-muted v2-set-small">{W.noDetails}</p>}
            </>
          )}
          {preview.command ? (
            <div className="v2-plugin-command" data-testid="v2-plugin-command">
              <b>{W.commandTitle}</b>
              <pre>{preview.command.command}</pre>
              <div className="v2-muted v2-set-small">
                {W.checksum}: <code data-testid="v2-plugin-sha">{preview.command.sha256}</code>
              </div>
              <p className="v2-muted v2-set-small">{W.commandNote}</p>
              <Checkbox label={W.approveCommand} checked={approved} onChange={(event) => setApproved(event.currentTarget.checked)} data-testid="v2-plugin-approve" />
            </div>
          ) : null}
          <Button variant="primary" disabled={busy !== null || !canInstall(preview, approved)} onClick={install} data-testid="v2-plugin-install">
            {busy === 'add' ? W.adding : W.installEverywhere}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p className="v2-field-error" role="alert" data-testid="v2-plugin-error">
          {error}
        </p>
      ) : null}
    </Card>
  );
}

function Extras({ view, onChange }: { readonly view: PluginsView; readonly onChange: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const add = (id: string): void => {
    setBusy(id);
    api
      .addPlugin({ id })
      .then(
        () => toast({ text: W.added(id) }),
        (error: unknown) => toast({ text: errorText(error), tone: 'error' }),
      )
      .finally(() => {
        setBusy(null);
        onChange();
      });
  };
  return (
    <Card pad className="v2-set-card" data-testid="v2-plugin-extras">
      <h3>{W.extrasTitle}</h3>
      <p className="v2-muted v2-set-small">{W.extrasSub}</p>
      {view.extras.map((extra) => (
        <div key={extra.id} className="v2-set-row" data-testid="v2-plugin-extra" data-id={extra.id}>
          <span className="v2-grow">
            <b>{extra.id}</b> <span className="v2-muted v2-set-small">{extra.accounts.join(', ')}</span>
          </span>
          <Button size="sm" disabled={busy !== null} onClick={() => add(extra.id)} data-testid="v2-plugin-add-everywhere">
            {W.addEverywhere}
          </Button>
        </div>
      ))}
    </Card>
  );
}
