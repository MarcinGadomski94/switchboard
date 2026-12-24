import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ArtifactKind, ArtifactListItem } from '../../core/api.ts';
import { ARTIFACT_PDF_TYPE, ARTIFACT_SAVE_BODY_MAX, artifactExtension, artifactFileName, isArtifactKind } from '../../core/artifacts.ts';
import { AGENT_SESSION_HEADER } from '../../core/todos.ts';
import { pageFrame, pageMetaTag, pagePolicy, withPageMeta } from '../agent-files/page.ts';
import { ArtifactError } from '../artifacts/service.ts';
import type { ApiContext } from '../routes.ts';
import { contentDisposition } from './attachments.ts';
import { isPeerRequest } from './machines.ts';
import type { PendingRoute } from './not-implemented.ts';

/** Artifact routes (contract → REST) not implemented yet: none. */
export const ARTIFACT_ROUTES_PENDING: readonly PendingRoute[] = [];

/** D89: the raw route (a version's bytes); the peers' proxy passes its answer on as bytes. */
export const ARTIFACT_RAW_ROUTE = '/api/sessions/:id/artifacts/:artifactId/versions/:n/raw';

/**
 * D89: the CSP of an `html` version. `sandbox allow-scripts` (no
 * `allow-same-origin`) gives the page an opaque origin even when it is opened on
 * its own, so it never reaches the app's cookie, storage or API; `default-src
 * 'none'` lets its own inline scripts, styles and `data:` images run and nothing
 * load or connect; only the app may frame it.
 */
export const HTML_ARTIFACT_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/**
 * D180 (`docs/security.md` → *Artifacts*): the CSP an HTML result is shown under. A sandboxed
 * page may send its own frame to any address, and only the document that frames it can refuse
 * that (`frame-src`); this app's own page states no such rule, so an HTML result could leave to
 * another site. It is now shown as the agent page view is (`agent-files/page.ts`): a frame
 * document under these rules (`sandbox allow-scripts`, nothing from an address, `frame-src blob:`)
 * shows the result from a `blob:` in a frame of its own. The same rules are stated in a `<meta>`
 * in the frame document and in the result itself, so they hold when a header is taken off on the
 * way. `?download` still answers the file as it is (under {@link HTML_ARTIFACT_CSP}).
 */
export const HTML_FRAME_CSP = pagePolicy(true).header;

/** D180: the frame document an HTML result is shown in ({@link HTML_FRAME_CSP}). */
export function htmlArtifactFrame(html: string, title: string): string {
  return pageFrame(withPageMeta(html, pageMetaTag(true)), title, true);
}

/** D89: the CSP of every other version: nothing runs or loads (an SVG's scripts included); only the app may frame it. */
export const STATIC_ARTIFACT_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'";

/**
 * D126: the CSP of a `pdf` version: only the app may frame it, nothing more. No
 * `sandbox` (Chrome and Firefox refuse to start their PDF viewer in a sandboxed
 * document) and no `default-src` / `object-src` (Chrome's viewer is an embed in a
 * document the browser makes under this CSP, Firefox's is pdf.js under it: a
 * fetch-directive could block them). A PDF never runs as a page: it is served as
 * `application/pdf` with `nosniff`, so no browser reads it as HTML (the same
 * reasoning as the D57 PDF attachments, which carry no CSP at all).
 */
export const PDF_ARTIFACT_CSP = "frame-ancestors 'self'";

/**
 * D89 (`docs/security.md` → *Artifacts*): the headers a version is served with:
 * `html` as `text/html` under {@link HTML_ARTIFACT_CSP}; `svg` as `image/svg+xml`
 * and images as their sniffed type, under {@link STATIC_ARTIFACT_CSP}; D126: a
 * PDF as `application/pdf` under {@link PDF_ARTIFACT_CSP}; every other
 * text as `text/plain` (never rendered by the browser). `?download` makes it an
 * attachment named after the title (`text/csv` for a CSV). Always `nosniff`.
 */
export function artifactHeaders(
  artifact: { readonly kind: ArtifactKind; readonly title: string; readonly language: string | null },
  mediaType: string | null,
  download: boolean,
): Record<string, string> {
  const name = artifactFileName(artifact.title, artifactExtension(artifact.kind, artifact.language, mediaType));
  const type =
    artifact.kind === 'html'
      ? 'text/html; charset=utf-8'
      : artifact.kind === 'svg'
        ? 'image/svg+xml'
        : artifact.kind === 'image'
          ? (mediaType ?? 'application/octet-stream')
          : artifact.kind === 'pdf'
            ? ARTIFACT_PDF_TYPE
            : artifact.kind === 'csv' && download
            ? 'text/csv; charset=utf-8'
            : 'text/plain; charset=utf-8';
  return {
    'content-type': type,
    'content-disposition': contentDisposition(download ? 'attachment' : 'inline', name),
    'x-content-type-options': 'nosniff',
    'content-security-policy': artifact.kind === 'html' ? HTML_ARTIFACT_CSP : artifact.kind === 'pdf' ? PDF_ARTIFACT_CSP : STATIC_ARTIFACT_CSP,
    'cache-control': 'private, max-age=3600',
    'cross-origin-resource-policy': 'same-origin',
  };
}

function sendArtifactError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof ArtifactError) return reply.code(error.status).send(error.body());
  throw error;
}

/** The session the agent token was checked for (`security.ts` refused the request without a valid one). */
function agentSession(request: FastifyRequest): string {
  const value = request.headers[AGENT_SESSION_HEADER];
  return typeof value === 'string' ? value : '';
}

function lastValue(raw: unknown): string {
  const value = Array.isArray(raw) ? raw.at(-1) : raw;
  return typeof value === 'string' ? value : '';
}

/** D89: the Artifacts page's filters: `kind` (kinds separated by commas; an unknown one matches nothing), `session` (a session id), `q` (title, kind, language, session, machine). */
export function filterArtifacts(items: readonly ArtifactListItem[], query: { readonly q?: string; readonly kind?: string; readonly session?: string }): ArtifactListItem[] {
  const kinds = (query.kind ?? '')
    .split(',')
    .map((kind) => kind.trim().toLowerCase())
    .filter((kind) => kind !== '');
  const needle = (query.q ?? '').trim().toLowerCase();
  const session = (query.session ?? '').trim();
  return items.filter((item) => {
    if (kinds.length > 0 && !kinds.some((kind) => isArtifactKind(kind) && kind === item.kind)) return false;
    if (session !== '' && item.sessionId !== session) return false;
    if (needle === '') return true;
    const text = [item.title, item.kind, item.language ?? '', item.sessionName ?? '', item.sessionTitle ?? '', item.machine?.name ?? ''].join(' ').toLowerCase();
    return text.includes(needle);
  });
}

/**
 * D89 · artifacts saved on purpose (`docs/artifacts.md`; contract: the D89 section
 * of `docs/handoff/contracts/local-api.md`):
 *
 * - `GET /api/artifacts?q=&kind=&session=` → {@link ArtifactListItem}[]: this
 *   machine's and (D48) the paired machines' (as last known), newest first.
 * - `GET /api/sessions/{id}/artifacts` → `Artifact[]`; `POST` (Save as artifact)
 *   `ArtifactSaveInput` (no `path`) → 201 `ArtifactSaveResult`.
 * - `GET /api/sessions/{id}/artifacts/{artifactId}[?version=n]` → `ArtifactDetail`;
 *   `DELETE` → 204.
 * - `POST …/{artifactId}/opened` → 204 (D200): the developer opened or downloaded it.
 * - `DELETE /api/artifacts/{artifactId}` → 204: an artifact whose session is gone
 *   (`sessionId` `null`); 409 `has-session` while its session exists (the session's
 *   route deletes it). A paired machine's goes through `/api/machines/{id}/api/artifacts/{artifactId}`.
 * - `GET …/{artifactId}/versions/{n}/raw[?download]` → the version's bytes
 *   ({@link artifactHeaders}); D89 ruling: `?render` on a Mermaid version → the
 *   sandboxed page that draws it (`mermaidPage`), under {@link HTML_ARTIFACT_CSP}.
 * - The agent's (`artifact_*` tools): `GET /agent/v1/artifacts`, `POST
 *   /agent/v1/artifacts` (`path` allowed), `GET /agent/v1/artifacts/{artifactId}[?version=n]`:
 *   the session is the one the agent token belongs to.
 *
 * A peer's session (`r~<machine>~<id>`) is forwarded to its machine like every session route.
 */
export async function registerArtifactRoutes(app: FastifyInstance, context: ApiContext): Promise<void> {
  const { artifacts } = context;

  app.get<{ Querystring: { q?: string | string[]; kind?: string | string[]; session?: string | string[] } }>('/api/artifacts', async (request): Promise<ArtifactListItem[]> => {
    const local = await artifacts.listAll();
    const all = isPeerRequest(request) ? local : [...local, ...context.peers.remoteArtifacts()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return filterArtifacts(all, { q: lastValue(request.query.q), kind: lastValue(request.query.kind), session: lastValue(request.query.session) });
  });

  // An artifact whose session is gone (the Artifacts page's rows without a session).
  app.delete<{ Params: { artifactId: string } }>('/api/artifacts/:artifactId', async (request, reply) => {
    try {
      await artifacts.removeOrphan(request.params.artifactId);
      return reply.code(204).send();
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>('/api/sessions/:id/artifacts', async (request, reply) => {
    try {
      return await artifacts.list(request.params.id);
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/artifacts', { bodyLimit: ARTIFACT_SAVE_BODY_MAX }, async (request, reply) => {
    try {
      return reply.code(201).send(await artifacts.save(request.params.id, request.body, 'developer'));
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.get<{ Params: { id: string; artifactId: string }; Querystring: { version?: string } }>('/api/sessions/:id/artifacts/:artifactId', async (request, reply) => {
    try {
      return await artifacts.detail(request.params.id, request.params.artifactId, request.query.version);
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.delete<{ Params: { id: string; artifactId: string } }>('/api/sessions/:id/artifacts/:artifactId', async (request, reply) => {
    try {
      await artifacts.remove(request.params.id, request.params.artifactId);
      return reply.code(204).send();
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.post<{ Params: { id: string; artifactId: string } }>('/api/sessions/:id/artifacts/:artifactId/opened', async (request, reply) => {
    try {
      await artifacts.accessed(request.params.id, request.params.artifactId, 'developer');
      return reply.code(204).send();
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.get<{ Params: { id: string; artifactId: string; n: string }; Querystring: { download?: unknown; render?: unknown } }>(ARTIFACT_RAW_ROUTE, async (request, reply) => {
    try {
      const raw = await artifacts.raw(request.params.id, request.params.artifactId, request.params.n);
      // D89 ruling: `?render` on a Mermaid version: the page that draws it, sandboxed like an HTML artifact.
      const page = request.query.render !== undefined && request.query.download === undefined ? await artifacts.mermaidView(raw) : null;
      // D180: the Mermaid page goes through the same frame document as an HTML result (it cannot leave), never cached (an upgrade's rules apply at once).
      if (page !== null) {
        for (const [name, value] of Object.entries(artifactHeaders({ ...raw.artifact, kind: 'html' }, null, false))) reply.header(name, value);
        reply.header('content-security-policy', HTML_FRAME_CSP);
        reply.header('cache-control', 'no-cache');
        return reply.send(htmlArtifactFrame(page, raw.artifact.title));
      }
      for (const [name, value] of Object.entries(artifactHeaders(raw.artifact, raw.version.mediaType, request.query.download !== undefined))) reply.header(name, value);
      // D180: an HTML result is shown inside a frame document whose `frame-src blob:` keeps it where it is (a sandboxed page may otherwise send its own frame anywhere); never cached, so an upgraded install never shows one under older rules.
      if (raw.artifact.kind === 'html' && request.query.download === undefined) {
        reply.header('content-security-policy', HTML_FRAME_CSP);
        reply.header('cache-control', 'no-cache');
        return reply.send(htmlArtifactFrame(raw.bytes.toString('utf8'), raw.artifact.title));
      }
      return reply.send(raw.bytes);
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  // ── the agent's routes (the `switchboard` MCP helper's artifact_* tools) ──

  app.get('/agent/v1/artifacts', async (request, reply) => {
    try {
      return await artifacts.list(agentSession(request), 'agent');
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.post('/agent/v1/artifacts', { bodyLimit: ARTIFACT_SAVE_BODY_MAX }, async (request, reply) => {
    try {
      return reply.code(201).send(await artifacts.save(agentSession(request), request.body, 'agent'));
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });

  app.get<{ Params: { artifactId: string }; Querystring: { version?: string } }>('/agent/v1/artifacts/:artifactId', async (request, reply) => {
    try {
      const detail = await artifacts.detail(agentSession(request), request.params.artifactId, request.query.version);
      await artifacts.accessed(agentSession(request), detail.id, 'agent');
      return detail;
    } catch (error) {
      return sendArtifactError(reply, error);
    }
  });
}
