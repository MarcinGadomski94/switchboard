import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Artifact, ArtifactAuthor, ArtifactDetail, ArtifactKind, ArtifactListItem, ArtifactSaveResult } from '../../core/api.ts';
import {
  ARTIFACT_IMAGE_MAX,
  ARTIFACT_IMAGE_TYPES,
  ARTIFACT_KINDS,
  ARTIFACT_PDF_MAX,
  ARTIFACT_PDF_TYPE,
  ARTIFACT_TEXT_MAX,
  ARTIFACT_VERSIONS_MAX,
  ARTIFACTS_PER_SESSION_MAX,
  artifactExtension,
  artifactSizeLabel,
  checkArtifactLanguage,
  checkArtifactTitle,
  isArtifactKind,
  isPdfBytes,
  kindTag,
  textContentProblem,
  utf8Size,
} from '../../core/artifacts.ts';
import { sniffType } from '../../core/attachments.ts';
import type { EventPayload } from '../../core/event-payload.ts';
import { ATTACHMENTS_DIR } from '../attachments/service.ts';
import type { ArtifactRecord, ArtifactVersionInput, ArtifactVersionRecord } from '../db/repos/artifacts.ts';
import type { SessionRecord } from '../db/repos/sessions.ts';
import type { Store } from '../db/store.ts';
import { ARTIFACT_DISCARD, ARTIFACT_KEEP, type SystemItemService } from '../inbox/system-items.ts';
import { toArtifact } from '../sessions/wire.ts';
import type { HubBus } from '../hub/bus.ts';

/** The data folder's subfolder for image (and, D126, PDF) versions: `<dataDir>/artifacts/<id>/<n>.<ext>`. */
export const ARTIFACTS_DIR = 'artifacts';

/** An artifact id as {@link ArtifactService} makes them (10 hex characters); anything else names no artifact. */
const ARTIFACT_ID = /^[a-f0-9]{10}$/;

/** A refusal, sent as `{ error, message }` with `status`. */
export class ArtifactError extends Error {
  override name = 'ArtifactError';
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }

  /** The answer's body. */
  body(): { readonly error: string; readonly message: string } {
    return { error: this.code, message: this.message };
  }
}

/** D211: how much of a text artifact its Needs-you item shows (characters). */
const DRAFT_PREVIEW_MAX = 400;

/** Options of {@link ArtifactService}. */
export interface ArtifactServiceOptions {
  readonly store: Store;
  readonly bus: HubBus;
  readonly dataDir: string;
  /** Publishes the session's `sessionUpdated` (the header's Artifacts count). */
  readonly announce?: (sessionId: string) => Promise<void>;
  /** D211: the Needs-you item that asks to keep an agent's artifact (absent: nothing is asked). */
  readonly systemItems?: Pick<SystemItemService, 'artifactNotice' | 'closeArtifactNotice'>;
  /** A new artifact id (tests pin it). */
  readonly newId?: () => string;
  /** D89 ruling: the built UI's folder, whose `vendor/mermaid.min.js` draws Mermaid artifacts (absent: Mermaid shows as source). */
  readonly webRoot?: string;
}

/** D89 ruling: where the build puts the pinned Mermaid bundle (vite.config.ts → `mermaidVendor`). */
export const MERMAID_BUNDLE = path.join('vendor', 'mermaid.min.js');

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * D89 ruling 2026-10-09: the page that draws a Mermaid version, served by the raw
 * route (`?render`) under the HTML sandbox CSP and framed sandboxed, so Mermaid
 * runs in an opaque origin, never in the app's. The library is inlined (a
 * sandboxed page's own requests carry no cookie, so it could not load it from the
 * app). `securityLevel: 'strict'`; a source Mermaid cannot parse shows as source
 * with the error's first line. `library` `null` (a build without the bundle): the
 * source with a note.
 */
export function mermaidPage(title: string, source: string, library: string | null): string {
  const script = library
    ? `<script>${library.replace(/<\/script/gi, '<\\/script')}</script>
<script>
(async () => {
  const src = document.getElementById('src').textContent;
  try {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' });
    const { svg } = await mermaid.render('sb-mermaid', src);
    document.getElementById('d').innerHTML = svg;
    document.body.dataset.state = 'drawn';
  } catch (error) {
    document.getElementById('msg').textContent = String((error && error.message) || error).split('\\n')[0];
    document.body.dataset.state = 'failed';
  }
})();
</script>`
    : '<script>document.getElementById("msg").textContent = "this build has no Mermaid renderer"; document.body.dataset.state = "failed";</script>';
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
html,body{margin:0;background:#fff;color:#1b1c1f;font:14px system-ui,sans-serif}
#d{padding:16px;display:flex;justify-content:center}#d svg{max-width:100%;height:auto}
#err,#src{display:none}#err{color:#b42318;padding:16px 16px 0}
#src{white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace;padding:12px 16px;margin:0}
body[data-state=failed] #err,body[data-state=failed] #src{display:block}
</style></head><body data-state="drawing">
<div id="err">This diagram could not be drawn (<span id="msg"></span>). Its source:</div>
<div id="d"></div><pre id="src">${escapeHtml(source)}</pre>
${script}
</body></html>
`;
}

/** A version's bytes as the `raw` route serves them. */
export interface ArtifactRaw {
  readonly artifact: ArtifactRecord;
  readonly version: ArtifactVersionRecord;
  readonly bytes: Buffer;
}

/** The raw fields of a save (`ArtifactSaveInput` as it arrived). */
type SaveBody = Readonly<Record<string, unknown>>;

/**
 * D89 · artifacts saved on purpose (`docs/artifacts.md`): the session's agent saves
 * them through `/agent/v1/artifacts` (`artifact_save`), the developer through
 * `POST /api/sessions/{id}/artifacts` (Save as artifact). A save with the id of one
 * of the session's artifacts adds a version. Text versions live in the database;
 * image and (D126) PDF versions in `<dataDir>/artifacts/<id>/<n>.<ext>` (folder 0700, files 0600).
 * A `path` (the agent's only) is copied at save time, and only from inside the
 * session's working folders (its folder, its working folder, its worktrees),
 * symbolic links resolved first. Every change publishes `artifactsChanged` and the
 * session's `sessionUpdated`.
 */
export class ArtifactService {
  readonly #store: Store;
  readonly #bus: HubBus;
  readonly #root: string;
  readonly #dataDir: string;
  readonly #announce: ((sessionId: string) => Promise<void>) | null;
  readonly #systemItems: ArtifactServiceOptions['systemItems'];
  readonly #newId: () => string;
  readonly #webRoot: string | null;
  #mermaid: Promise<string | null> | null = null;

  constructor(options: ArtifactServiceOptions) {
    this.#store = options.store;
    this.#bus = options.bus;
    this.#dataDir = options.dataDir;
    this.#root = path.join(options.dataDir, ARTIFACTS_DIR);
    this.#announce = options.announce ?? null;
    this.#systemItems = options.systemItems;
    this.#newId = options.newId ?? (() => randomBytes(5).toString('hex'));
    this.#webRoot = options.webRoot ?? null;
  }

  /** D89 ruling: the pinned Mermaid bundle of the build, read once (`null` when the build has none). */
  #mermaidLibrary(): Promise<string | null> {
    this.#mermaid ??= this.#webRoot ? readFile(path.join(this.#webRoot, MERMAID_BUNDLE), 'utf8').catch(() => null) : Promise.resolve(null);
    return this.#mermaid;
  }

  /** D89 ruling: the sandboxed page that draws a Mermaid version (the raw route's `?render`); `null` for any other kind. */
  async mermaidView(raw: ArtifactRaw): Promise<string | null> {
    if (raw.artifact.kind !== 'mermaid' || raw.version.content === null) return null;
    return mermaidPage(raw.artifact.title, raw.version.content, await this.#mermaidLibrary());
  }

  async #session(sessionId: string): Promise<SessionRecord> {
    const session = await this.#store.sessions.get(sessionId);
    if (!session) throw new ArtifactError(404, 'not-found', `no session ${sessionId}`);
    return session;
  }

  /** Artifact `artifactId` of session `sessionId`, else 404. */
  async #artifact(sessionId: string, artifactId: string): Promise<ArtifactRecord> {
    const record = ARTIFACT_ID.test(artifactId) ? await this.#store.artifacts.get(artifactId) : null;
    if (!record && ARTIFACT_ID.test(artifactId) && (await this.#declined(sessionId, artifactId))) {
      throw new ArtifactError(409, 'declined', `the developer chose not to keep artifact ${artifactId}: do not save it again unless they ask; give the content in the chat if they still need it`);
    }
    if (!record || record.sessionId !== sessionId) throw new ArtifactError(404, 'not-found', `no artifact ${artifactId} in this session (artifact_list shows the ids)`);
    return record;
  }

  /** The session's artifacts, newest first; D211: with its drafts for the `agent`. */
  async list(sessionId: string, by: ArtifactAuthor = 'developer'): Promise<Artifact[]> {
    await this.#session(sessionId);
    return (await this.#store.artifacts.list({ sessionId, drafts: by === 'agent' })).map(toArtifact);
  }

  /** One artifact, its versions and one version's text (the latest unless `version` names another). */
  async detail(sessionId: string, artifactId: string, version?: unknown): Promise<ArtifactDetail> {
    await this.#session(sessionId);
    const record = await this.#artifact(sessionId, artifactId);
    const n = version === undefined || version === null || version === '' ? record.versions : Number(version);
    if (!Number.isInteger(n) || n < 1) throw new ArtifactError(422, 'invalid', 'version must be a whole number from 1');
    const chosen = await this.#store.artifacts.version(record.id, n);
    if (!chosen) throw new ArtifactError(404, 'not-found', `artifact ${artifactId} has no version ${n} (it has ${record.versions})`);
    const versions = await this.#store.artifacts.versions(record.id);
    return { ...toArtifact(record), versionList: versions.map(versionInfo), version: { ...versionInfo(chosen), content: chosen.content } };
  }

  /**
   * D200: the developer opened artifact `artifactId` (the UI says so: reading a version's bytes is also how a
   * thumbnail loads), or an agent read it. Publishes `artifactsChanged` (`accessed`), so every list follows.
   */
  async accessed(sessionId: string, artifactId: string, by: ArtifactAuthor): Promise<void> {
    await this.#session(sessionId);
    const record = await this.#artifact(sessionId, artifactId);
    await this.#store.artifacts.markAccessed(record.id, by);
    this.#bus.publish('artifactsChanged', { sessionId, artifactId: record.id, change: 'accessed' });
  }

  /** A version's bytes (text as UTF-8), for the `raw` route. */
  async raw(sessionId: string, artifactId: string, n: unknown): Promise<ArtifactRaw> {
    await this.#session(sessionId);
    const record = await this.#artifact(sessionId, artifactId);
    const number = Number(n);
    const version = Number.isInteger(number) && number >= 1 ? await this.#store.artifacts.version(record.id, number) : null;
    if (!version) throw new ArtifactError(404, 'not-found', `artifact ${artifactId} has no version ${String(n)}`);
    if (version.content !== null) return { artifact: record, version, bytes: Buffer.from(version.content, 'utf8') };
    const file = this.#fileOf(version.file);
    try {
      return { artifact: record, version, bytes: await readFile(file) };
    } catch {
      throw new ArtifactError(404, 'not-found', `the file of artifact ${artifactId} version ${version.n} is gone`);
    }
  }

  /** An image version's absolute path; refuses anything outside the artifacts folder. */
  #fileOf(relative: string | null): string {
    const file = path.resolve(this.#dataDir, relative ?? '');
    if (relative === null || !file.startsWith(this.#root + path.sep)) throw new ArtifactError(404, 'not-found', 'no such artifact file');
    return file;
  }

  /**
   * Saves an artifact for session `sessionId` (D89): a new one, or with `id` a new
   * version of one of its artifacts. `author` = who saves; only the agent may give a
   * `path`. 404 unknown session / artifact; 422 a bad field; 409 too many artifacts
   * or versions; 413 too large.
   */
  async save(sessionId: string, body: unknown, author: ArtifactAuthor): Promise<ArtifactSaveResult> {
    const session = await this.#session(sessionId);
    const input: SaveBody = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as SaveBody) : {};
    const title = checkArtifactTitle(input['title']);
    if (!title.ok) throw new ArtifactError(422, 'invalid', title.message);
    const kind = input['kind'];
    if (!isArtifactKind(kind)) throw new ArtifactError(422, 'invalid', `kind must be one of ${ARTIFACT_KINDS.join(', ')}`);
    const language = checkArtifactLanguage(input['language']);
    if (!language.ok) throw new ArtifactError(422, 'invalid', language.message);
    const id = typeof input['id'] === 'string' && input['id'].trim() !== '' ? input['id'].trim().replace(/^\[|\]$/g, '') : null;
    const existing = id === null ? null : await this.#artifact(sessionId, id);
    if (existing && existing.kind !== kind) throw new ArtifactError(422, 'invalid', `artifact ${existing.id} is ${existing.kind}: a new version keeps its kind (save a new artifact for another kind)`);
    if (existing && existing.versions >= ARTIFACT_VERSIONS_MAX) throw new ArtifactError(409, 'too-many', `artifact ${existing.id} has ${ARTIFACT_VERSIONS_MAX} versions, the most it keeps: save a new artifact`);
    if (!existing && (await this.#store.artifacts.count(sessionId)) >= ARTIFACTS_PER_SESSION_MAX) {
      throw new ArtifactError(409, 'too-many', `this session has ${ARTIFACTS_PER_SESSION_MAX} artifacts, the most it keeps: update one with its id instead`);
    }
    const content = await this.#content(session, kind, input, author);
    const artifactId = existing?.id ?? (await this.#freshId());
    const n = existing ? existing.versions + 1 : 1;
    let version: ArtifactVersionInput;
    if (content.kind === 'file') {
      const relative = path.join(ARTIFACTS_DIR, artifactId, `${n}.${artifactExtension(kind, null, content.mediaType)}`);
      await mkdir(path.join(this.#root, artifactId), { recursive: true, mode: 0o700 });
      await writeFile(path.join(this.#dataDir, relative), content.bytes, { mode: 0o600 });
      version = { content: null, file: relative.split(path.sep).join('/'), mediaType: content.mediaType, size: content.bytes.length, createdBy: author };
    } else {
      version = { content: content.text, file: null, mediaType: null, size: utf8Size(content.text), createdBy: author };
    }
    const lang = kind === 'code' ? language.value : null;
    const saved = existing
      ? await this.#store.artifacts.addVersion(existing.id, { title: title.value, language: lang, version })
      : await this.#store.artifacts.create({ id: artifactId, sessionId, title: title.value, kind, language: lang, version, draft: author === 'agent' && (await this.#asksFirst(sessionId)) });
    if (!saved) throw new ArtifactError(404, 'not-found', `no artifact ${artifactId} in this session`);
    await this.#changed(sessionId, saved.id, 'saved');
    if (saved.draft) {
      const size = `${kindTag(saved)} · ${artifactSizeLabel(saved.size)}`;
      const start = version.content !== null && kind !== 'html' && kind !== 'svg' ? version.content.trim().slice(0, DRAFT_PREVIEW_MAX) : '';
      const cut = start.length === DRAFT_PREVIEW_MAX ? '…' : '';
      await this.#systemItems?.artifactNotice({ sessionId, artifactId: saved.id, source: session.title ?? session.name, title: saved.title, detail: start === '' ? size : `${size}\n\n${start}${cut}` });
    }
    return { artifact: toArtifact(saved), version: saved.versions, created: existing === null };
  }

  /**
   * D211: whether the developer is asked before an artifact of this session's agent counts: the setting is on and the
   * agent is not doing scheduled work: a loop's firing, or a routine's run before the developer wrote to it.
   */
  async #asksFirst(sessionId: string): Promise<boolean> {
    if (!this.#systemItems || (await this.#store.settings.get('artifacts.askFirst')) === false) return false;
    const { events, schedules } = this.#store;
    const last = await events.latestUserMessageId(sessionId);
    const payload = last > 0 ? ((await events.get(last))?.payload as EventPayload | undefined) : null;
    if (payload?.type === 'user' && payload.loop) return false;
    return (await schedules.runBySession(sessionId)) === null || (await events.countUserMessages(sessionId)) > 1;
  }

  /** D211: the developer said Don't keep to this session's artifact `artifactId`. */
  async #declined(sessionId: string, artifactId: string): Promise<boolean> {
    return (await this.#store.systemItems.list(['closed'])).some((item) => item.kind === ARTIFACT_KEEP && item.sessionId === sessionId && item.closedAction === ARTIFACT_DISCARD && (item.payload as { artifactId?: unknown } | null)?.artifactId === artifactId);
  }

  /** D211: the developer's answer about a draft: it joins the lists, or goes. An artifact already gone needs nothing. */
  async decide(artifactId: string, keep: boolean): Promise<void> {
    const record = await this.#store.artifacts.get(artifactId);
    if (!record?.draft) return;
    if (!keep) return this.#delete(record, record.sessionId);
    await this.#store.artifacts.keep(record.id);
    await this.#changed(record.sessionId, record.id, 'saved');
  }

  async #freshId(): Promise<string> {
    for (;;) {
      const id = this.#newId();
      if (!(await this.#store.artifacts.get(id))) return id;
    }
  }

  /** The version's text, or its file's bytes (an image; D126 a PDF), from `content` or (the agent's) `path`. */
  async #content(
    session: SessionRecord,
    kind: ArtifactKind,
    input: SaveBody,
    author: ArtifactAuthor,
  ): Promise<{ readonly kind: 'text'; readonly text: string } | { readonly kind: 'file'; readonly bytes: Buffer; readonly mediaType: string }> {
    const hasContent = typeof input['content'] === 'string';
    const hasPath = typeof input['path'] === 'string' && input['path'].trim() !== '';
    if (hasContent && hasPath) throw new ArtifactError(422, 'invalid', 'give content or path, not both');
    if (hasPath && author !== 'agent') throw new ArtifactError(422, 'invalid', 'path is for the agent (artifact_save); give content');
    if (kind === 'image') {
      if (!hasPath) throw new ArtifactError(422, 'invalid', 'an image artifact needs path: a png, jpg, gif or webp file in the session\'s working folders');
      const bytes = await this.#readSessionFile(session, input['path'] as string, ARTIFACT_IMAGE_MAX);
      const sniffed = sniffType(bytes);
      if (!sniffed || !ARTIFACT_IMAGE_TYPES[sniffed]) throw new ArtifactError(422, 'invalid', 'the file is not a png, jpg, gif or webp image');
      return { kind: 'file', bytes, mediaType: sniffed };
    }
    if (kind === 'pdf') {
      // D126: like an image: by path only, its own size limit, checked by its header.
      if (!hasPath) throw new ArtifactError(422, 'invalid', 'a pdf artifact needs path: a PDF file in the session\'s working folders');
      const bytes = await this.#readSessionFile(session, input['path'] as string, ARTIFACT_PDF_MAX);
      if (!isPdfBytes(bytes)) throw new ArtifactError(422, 'invalid', 'the file is not a PDF (it does not start with %PDF-)');
      return { kind: 'file', bytes, mediaType: ARTIFACT_PDF_TYPE };
    }
    let text: string;
    if (hasPath) {
      const bytes = await this.#readSessionFile(session, input['path'] as string, ARTIFACT_TEXT_MAX);
      if (bytes.includes(0)) throw new ArtifactError(422, 'invalid', `the file is not text: a ${kind} artifact is text`);
      text = bytes.toString('utf8');
    } else if (hasContent) {
      text = input['content'] as string;
    } else {
      throw new ArtifactError(422, 'invalid', 'give content (the text) or path (a file to copy in)');
    }
    const problem = textContentProblem(kind, text);
    if (problem) throw new ArtifactError(problem.startsWith('content must be at most') ? 413 : 422, problem.startsWith('content must be at most') ? 'too-large' : 'invalid', problem);
    return { kind: 'text', text };
  }

  /**
   * A file the agent names: relative to the session's working folder, and (symbolic
   * links resolved) inside its folder, its working folder or one of its worktrees
   * (a chat, D106: its scratch folder, the folders it looks at or its attachments);
   * a regular file of at most `max` bytes.
   */
  async #readSessionFile(session: SessionRecord, given: string, max: number): Promise<Buffer> {
    const base = session.cwd ?? session.root;
    if (!base) throw new ArtifactError(422, 'invalid', 'this session has no working folder to copy a file from: give content');
    let real: string;
    try {
      real = await realpath(path.resolve(base, given.trim()));
    } catch {
      throw new ArtifactError(422, 'invalid', `no file ${given}`);
    }
    const worktrees = await this.#store.worktrees.list({ sessionId: session.id });
    // D106 follow-up (2026-10-28): a chat writes no files, so its working folders are what it may read: its scratch
    // folder, the folders it looks at and its attachments (`<dataDir>/attachments/<id>/`). Copied, never moved.
    const chatRoots = session.kind === 'chat' ? [...session.lookAt, path.join(this.#dataDir, ATTACHMENTS_DIR, session.id)] : [];
    const roots = [session.root, session.cwd, ...worktrees.map((worktree) => worktree.path), ...chatRoots].filter((dir): dir is string => typeof dir === 'string' && dir !== '');
    const realRoots = await Promise.all(roots.map((dir) => realpath(dir).catch(() => null)));
    const inside = realRoots.some((dir) => dir !== null && real.startsWith(dir + path.sep));
    if (!inside) throw new ArtifactError(422, 'invalid', `${given} is outside the session's working folders`);
    const info = await stat(real);
    if (!info.isFile()) throw new ArtifactError(422, 'invalid', `${given} is not a file`);
    if (info.size === 0) throw new ArtifactError(422, 'invalid', `${given} is empty`);
    if (info.size > max) throw new ArtifactError(413, 'too-large', `${given} is larger than ${max / 1024 / 1024} MB`);
    return readFile(real);
  }

  /** Deletes an artifact with every version (and its image or PDF files). */
  async remove(sessionId: string, artifactId: string): Promise<void> {
    await this.#session(sessionId);
    const record = await this.#artifact(sessionId, artifactId);
    await this.#delete(record, sessionId);
    if (record.draft) await this.#systemItems?.closeArtifactNotice(record.id, 'deleted');
  }

  /**
   * Deletes an artifact whose session is gone (the Artifacts page's rows without a
   * session) with every version and its image files, exactly as {@link remove}.
   * 404 unknown artifact; 409 `has-session` while its session exists (that
   * session's route deletes it).
   */
  async removeOrphan(artifactId: string): Promise<void> {
    const record = ARTIFACT_ID.test(artifactId) ? await this.#store.artifacts.get(artifactId) : null;
    if (!record) throw new ArtifactError(404, 'not-found', `no artifact ${artifactId}`);
    if (record.sessionId !== null && (await this.#store.sessions.get(record.sessionId))) {
      throw new ArtifactError(409, 'has-session', `artifact ${artifactId} belongs to session ${record.sessionId}: delete it with DELETE /api/sessions/${record.sessionId}/artifacts/${artifactId}`);
    }
    await this.#delete(record, null);
  }

  async #delete(record: ArtifactRecord, sessionId: string | null): Promise<void> {
    await this.#store.artifacts.delete(record.id);
    await rm(path.join(this.#root, record.id), { recursive: true, force: true });
    await this.#changed(sessionId, record.id, 'deleted');
  }

  /** Every artifact of this machine as the Artifacts page lists it (session name, title and folder), newest first. */
  async listAll(): Promise<ArtifactListItem[]> {
    const records = await this.#store.artifacts.list();
    const sessions = new Map((await this.#store.sessions.list()).map((session) => [session.id, session]));
    return records.map((record) => {
      const session = record.sessionId ? (sessions.get(record.sessionId) ?? null) : null;
      return {
        ...toArtifact(record),
        sessionName: session?.name ?? null,
        sessionTitle: session ? (session.title ?? session.name) : null,
        folder: session?.folderId ?? null,
        folderPath: session?.root ?? null,
      };
    });
  }

  /** Publishes `artifactsChanged` (`sessionId` `null`: an artifact without a session) and the session's `sessionUpdated`. */
  async #changed(sessionId: string | null, artifactId: string, change: 'saved' | 'deleted'): Promise<void> {
    this.#bus.publish('artifactsChanged', { sessionId, artifactId, change });
    if (sessionId !== null) await this.#announce?.(sessionId).catch(() => undefined);
  }
}

function versionInfo(version: Pick<ArtifactVersionRecord, 'n' | 'size' | 'createdBy' | 'createdAt'>): ArtifactDetail['versionList'][number] {
  return { n: version.n, size: version.size, createdBy: version.createdBy, createdAt: version.createdAt };
}
