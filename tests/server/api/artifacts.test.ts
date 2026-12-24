import { mkdir, readdir, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Artifact, ArtifactDetail, ArtifactListItem, ArtifactSaveResult, HubEvents } from '../../../src/core/api.ts';
import { ARTIFACT_IMAGE_MAX, ARTIFACT_PDF_MAX, ARTIFACT_TEXT_MAX, ARTIFACT_VERSIONS_MAX } from '../../../src/core/artifacts.ts';
import { AGENT_SESSION_HEADER } from '../../../src/core/todos.ts';
import { HTML_ARTIFACT_CSP, HTML_FRAME_CSP, PDF_ARTIFACT_CSP, STATIC_ARTIFACT_CSP, filterArtifacts } from '../../../src/server/api/artifacts.ts';
import { DEVICE_ALLOWED, matchesRule } from '../../../src/server/devices/local-only.ts';
import { peerApiAllowed } from '../../../src/server/peers/service.ts';
import { buildApp } from '../../../src/server/app.ts';
import { loadConfig } from '../../../src/server/config.ts';
import type { Store } from '../../../src/server/db/store.ts';
import { HubBus } from '../../../src/server/hub/bus.ts';
import { agentTokenFor } from '../../../src/server/todos/agent-token.ts';
import { generateToken } from '../../../src/server/token.ts';
import { makeTempDir, removeTempDir } from '../../helpers/net.ts';
import { minimalPdf } from '../../helpers/pdf.ts';
import { openTempStore } from '../../helpers/store.ts';

/**
 * D89 oracle (`docs/artifacts.md`): artifacts saved on purpose. The developer's
 * routes (`/api/sessions/{id}/artifacts…`, `/api/artifacts`) and the agent's
 * (`/agent/v1/artifacts`, the session token): create, versions, the `path` copy
 * (inside the session's folders only, symbolic links resolved), images, limits,
 * the raw route's headers (the HTML sandbox CSP), delete, the global list's filters
 * and the `artifactsChanged` events.
 */

const PORT = 4910; // inject() opens no socket; the port feeds the Host check only
const HOST = `127.0.0.1:${PORT}`;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const PDF = minimalPdf('Acme quarterly report');
const PDF_V2 = minimalPdf('Acme quarterly report, revised');

let tmp: string;
let work: string;
let store: Store;
let app: FastifyInstance;
let token: string;
let session: string;
let other: string;
const events: Array<HubEvents['artifactsChanged']> = [];
let clock = Date.parse('2026-10-09T10:00:00.000Z');

async function ui(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) {
  const response = await app.inject({
    method,
    url,
    headers: { host: HOST, cookie: `sb_token=${token}`, ...(method === 'GET' ? {} : { origin: `http://${HOST}` }) },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return { status: response.statusCode, body: response.body ? (response.headers['content-type']?.includes('json') ? response.json() : response.body) : null, headers: response.headers, raw: response.rawPayload };
}

async function agent(method: 'GET' | 'POST', url: string, body?: unknown, as = session) {
  const response = await app.inject({
    method,
    url,
    headers: { host: HOST, authorization: `Bearer ${agentTokenFor(token, as)}`, [AGENT_SESSION_HEADER]: as },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return { status: response.statusCode, body: response.body ? response.json() : null };
}

beforeAll(async () => {
  tmp = await makeTempDir('api-artifacts');
  work = path.join(tmp, 'work');
  await mkdir(path.join(work, 'docs'), { recursive: true });
  await writeFile(path.join(work, 'docs', 'report.md'), '# Report\n\nAll green.\n');
  await writeFile(path.join(work, 'shot.png'), PNG);
  await writeFile(path.join(work, 'bin.dat'), Buffer.from([1, 0, 2]));
  await writeFile(path.join(work, 'report.pdf'), PDF);
  await writeFile(path.join(work, 'report-v2.pdf'), PDF_V2);
  await writeFile(path.join(work, 'fake.pdf'), '<!doctype html><script>alert(1)</script>');
  // One byte over the PDF limit, with a real header (only the size refuses it). D177: grown with truncate (no 100 MB buffer).
  await writeFile(path.join(work, 'huge.pdf'), '%PDF-1.4\n');
  await truncate(path.join(work, 'huge.pdf'), ARTIFACT_PDF_MAX + 1);
  // D177: one byte over the text and image limits (refused by size before a byte is read).
  await writeFile(path.join(work, 'huge.md'), '# big\n');
  await truncate(path.join(work, 'huge.md'), ARTIFACT_TEXT_MAX + 1);
  await writeFile(path.join(work, 'huge.png'), PNG);
  await truncate(path.join(work, 'huge.png'), ARTIFACT_IMAGE_MAX + 1);
  await writeFile(path.join(tmp, 'secret.txt'), 'outside');
  await symlink(path.join(tmp, 'secret.txt'), path.join(work, 'link.txt'));
  store = await openTempStore(tmp, { now: () => new Date((clock += 60_000)) });
  // D211: these tests are about saved artifacts, not about asking first (artifact-ask.test.ts).
  await store.settings.set('artifacts.askFirst', false);
  token = generateToken();
  const bus = new HubBus();
  bus.subscribe((message) => {
    if (message.name === 'artifactsChanged') events.push(message.payload as HubEvents['artifactsChanged']);
  });
  const config = { ...loadConfig({ env: { SWITCHBOARD_DATA_DIR: tmp }, platform: 'linux', home: tmp, cwd: tmp }), port: PORT };
  app = await buildApp({ config, token, store, webRoot: tmp, bus });
  await app.ready();
  session = (await store.sessions.create({ name: 'pay-flow', claudeSessionId: '00000000-0000-4000-8000-000000000001', root: work, cwd: work })).id;
  other = (await store.sessions.create({ name: 'qa-pay', title: 'QA of pay', claudeSessionId: '00000000-0000-4000-8000-000000000002' })).id;
});

afterAll(async () => {
  await app?.close();
  await removeTempDir(tmp);
});

describe('D89 · saving', () => {
  let planId = '';

  it('the agent saves a new artifact (artifact_save) and a new version with its id; the developer saves from a message', async () => {
    const created = await agent('POST', '/agent/v1/artifacts', { title: 'Release plan', kind: 'markdown', content: '# Plan\n\n1. Ship\n' });
    expect(created.status).toBe(201);
    const result = created.body as ArtifactSaveResult;
    expect(result).toMatchObject({ version: 1, created: true, artifact: { title: 'Release plan', kind: 'markdown', createdBy: 'agent', versions: 1, sessionId: session, language: null } });
    expect(result.artifact.id).toMatch(/^[a-f0-9]{10}$/);
    planId = result.artifact.id;
    const again = await agent('POST', '/agent/v1/artifacts', { id: `[${planId}]`, title: 'Release plan v2', kind: 'markdown', content: '# Plan\n\n1. Ship\n2. Tell\n' });
    expect(again.body).toMatchObject({ version: 2, created: false, artifact: { id: planId, title: 'Release plan v2', versions: 2 } });
    const mine = await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'Snippet', kind: 'code', language: 'TS', content: 'export const a = 1;\n' });
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ created: true, artifact: { kind: 'code', language: 'ts', createdBy: 'developer' } });
    expect(events.filter((event) => event.sessionId === session).map((event) => event.change)).toEqual(['saved', 'saved', 'saved']);
  });

  it('lists the session\'s artifacts newest first; the detail has every version and one version\'s text', async () => {
    const list = (await ui('GET', `/api/sessions/${session}/artifacts`)).body as Artifact[];
    expect(list.map((a) => a.title)).toEqual(['Snippet', 'Release plan v2']);
    const latest = (await ui('GET', `/api/sessions/${session}/artifacts/${planId}`)).body as ArtifactDetail;
    expect(latest.versionList.map((v) => [v.n, v.createdBy])).toEqual([[1, 'agent'], [2, 'agent']]);
    expect(latest.version).toMatchObject({ n: 2, content: '# Plan\n\n1. Ship\n2. Tell\n' });
    expect(((await ui('GET', `/api/sessions/${session}/artifacts/${planId}?version=1`)).body as ArtifactDetail).version.content).toBe('# Plan\n\n1. Ship\n');
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${planId}?version=9`)).status).toBe(404);
    // Another session does not see it; the agent of another session cannot name it.
    expect((await ui('GET', `/api/sessions/${other}/artifacts/${planId}`)).status).toBe(404);
    expect((await agent('POST', '/agent/v1/artifacts', { id: planId, title: 'x', kind: 'markdown', content: 'y' }, other)).status).toBe(404);
    // The session detail carries the summaries (the header's count).
    const detail = (await ui('GET', `/api/sessions/${session}`)).body as { artifacts: Artifact[] };
    expect(detail.artifacts).toHaveLength(2);
  });

  it('copies a path from the session\'s working folders (text and image); refuses outside, a link out, binaries and a developer path', async () => {
    const doc = await agent('POST', '/agent/v1/artifacts', { title: 'Report', kind: 'markdown', path: 'docs/report.md' });
    expect(doc.status).toBe(201);
    const docId = (doc.body as ArtifactSaveResult).artifact.id;
    expect(((await ui('GET', `/api/sessions/${session}/artifacts/${docId}`)).body as ArtifactDetail).version.content).toBe('# Report\n\nAll green.\n');
    const image = await agent('POST', '/agent/v1/artifacts', { title: 'Screen', kind: 'image', path: path.join(work, 'shot.png') });
    expect(image.status).toBe(201);
    const imageId = (image.body as ArtifactSaveResult).artifact.id;
    expect(await readdir(path.join(tmp, 'artifacts', imageId))).toEqual(['1.png']);
    const raw = await ui('GET', `/api/sessions/${session}/artifacts/${imageId}/versions/1/raw`);
    expect(raw.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(raw.raw, PNG)).toBe(0);
    for (const [body, words] of [
      [{ title: 'x', kind: 'markdown', path: path.join(tmp, 'secret.txt') }, 'outside the session'],
      [{ title: 'x', kind: 'markdown', path: 'link.txt' }, 'outside the session'],
      [{ title: 'x', kind: 'markdown', path: '../secret.txt' }, 'outside the session'],
      [{ title: 'x', kind: 'markdown', path: 'bin.dat' }, 'not text'],
      [{ title: 'x', kind: 'image', path: 'docs/report.md' }, 'not a png'],
      [{ title: 'x', kind: 'image', content: 'abc' }, 'needs path'],
      [{ title: 'x', kind: 'markdown', path: 'nope.md' }, 'no file'],
      [{ title: 'x', kind: 'markdown', content: 'a', path: 'docs/report.md' }, 'not both'],
    ] as const) {
      const refused = await agent('POST', '/agent/v1/artifacts', body);
      expect(refused.status, JSON.stringify(body)).toBe(422);
      expect(String((refused.body as { message: string }).message), JSON.stringify(body)).toContain(words);
    }
    expect((await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'x', kind: 'markdown', path: 'docs/report.md' })).status).toBe(422);
  });

  it('checks the fields and the limits', async () => {
    for (const body of [
      { kind: 'markdown', content: 'x' },
      { title: 'a\nb', kind: 'markdown', content: 'x' },
      { title: 'x'.repeat(121), kind: 'markdown', content: 'x' },
      { title: 'x', kind: 'docx', content: 'x' },
      { title: 'x', kind: 'markdown', content: '   ' },
      { title: 'x', kind: 'svg', content: '<div>no svg</div>' },
      { title: 'x', kind: 'code', language: 'not a language!', content: 'x' },
      { title: 'x', kind: 'markdown' },
    ]) {
      expect((await ui('POST', `/api/sessions/${session}/artifacts`, body)).status, JSON.stringify(body)).toBe(422);
    }
    // D177: 100 MB per version: a 5 MB text (over the old 2 MB) saves; one byte over the limit (a file, by path) is 413.
    const five = await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'big', kind: 'markdown', content: 'x'.repeat(5 * 1024 * 1024) });
    expect(five.status, JSON.stringify(five.body).slice(0, 200)).toBe(201);
    expect((five.body as ArtifactSaveResult).artifact.size).toBe(5 * 1024 * 1024);
    for (const [body, words] of [[{ title: 'x', kind: 'markdown', path: 'huge.md' }, 'larger than 100 MB'], [{ title: 'x', kind: 'image', path: 'huge.png' }, 'larger than 100 MB']] as const) {
      const refused = await agent('POST', '/agent/v1/artifacts', body);
      expect(refused.status, JSON.stringify(body)).toBe(413);
      expect(String((refused.body as { message: string }).message)).toContain(words);
    }
    await ui('DELETE', `/api/sessions/${session}/artifacts/${(five.body as ArtifactSaveResult).artifact.id}`);
    // A new version keeps the kind.
    const csv = (await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'T', kind: 'csv', content: 'a,b\n1,2\n' })).body as ArtifactSaveResult;
    expect((await ui('POST', `/api/sessions/${session}/artifacts`, { id: csv.artifact.id, title: 'T', kind: 'markdown', content: 'x' })).status).toBe(422);
    expect((await ui('POST', '/api/sessions/nope/artifacts', { title: 'x', kind: 'markdown', content: 'x' })).status).toBe(404);
    expect(ARTIFACT_VERSIONS_MAX).toBe(100);
  });

  it('serves a version: html under the sandbox CSP, svg as an image, other text as text/plain; ?download names the file', async () => {
    const html = (await agent('POST', '/agent/v1/artifacts', { title: 'Mock', kind: 'html', content: '<!doctype html><p>hi</p><script>document.cookie</script>' })).body as ArtifactSaveResult;
    const page = await ui('GET', `/api/sessions/${session}/artifacts/${html.artifact.id}/versions/1/raw`);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    // D180: shown in a frame document that keeps it where it is: `frame-src blob:` (the result is a blob: in its frame), sandboxed, nothing from an address.
    expect(page.headers['content-security-policy']).toBe(HTML_FRAME_CSP);
    expect(HTML_FRAME_CSP).toMatch(/^sandbox allow-scripts;/);
    expect(HTML_FRAME_CSP).not.toContain('allow-same-origin');
    expect(HTML_FRAME_CSP).toContain("default-src 'none'");
    expect(HTML_FRAME_CSP).toContain('frame-src blob:');
    expect(HTML_FRAME_CSP).toContain("frame-ancestors 'self'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['cache-control']).toBe('no-cache');
    const frame = page.body as unknown as string;
    // The rules are stated in the frame document too (a header can be taken off on the way), and the result carries its own just after its doctype.
    expect(frame).toContain('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'');
    const held = JSON.parse(/<script type="application\/json" id="page"[^>]*>([\s\S]*?)<\/script>/.exec(frame)?.[1] ?? '""') as string;
    expect(held).toMatch(/^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:;[^"]*frame-src 'none'/);
    expect(held.endsWith('<p>hi</p><script>document.cookie</script>')).toBe(true);
    // Nothing the result holds can end the data block.
    const nasty = (await agent('POST', '/agent/v1/artifacts', { title: 'Nasty', kind: 'html', content: '<p></script><script>parent.location="https://x.example/"</script>' })).body as ArtifactSaveResult;
    const nastyFrame = (await ui('GET', `/api/sessions/${session}/artifacts/${nasty.artifact.id}/versions/1/raw`)).body as unknown as string;
    expect(nastyFrame.match(/<\/script/gi)).toHaveLength(2);
    // ?download answers the file as it is, under the result's own rules.
    const file = await ui('GET', `/api/sessions/${session}/artifacts/${html.artifact.id}/versions/1/raw?download`);
    expect(file.headers['content-security-policy']).toBe(HTML_ARTIFACT_CSP);
    expect(HTML_ARTIFACT_CSP).not.toContain('allow-same-origin');
    const svg = (await agent('POST', '/agent/v1/artifacts', { title: 'Logo', kind: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' })).body as ArtifactSaveResult;
    const image = await ui('GET', `/api/sessions/${session}/artifacts/${svg.artifact.id}/versions/1/raw`);
    expect(image.headers['content-type']).toBe('image/svg+xml');
    expect(image.headers['content-security-policy']).toBe(STATIC_ARTIFACT_CSP);
    const md = (await ui('GET', `/api/sessions/${session}/artifacts`)).body as Artifact[];
    const plan = md.find((a) => a.title === 'Release plan v2')!;
    const text = await ui('GET', `/api/sessions/${session}/artifacts/${plan.id}/versions/2/raw?download`);
    expect(text.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(text.headers['content-disposition']).toContain('attachment; filename="Release plan v2.md"');
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${plan.id}/versions/3/raw`)).status).toBe(404);
  });

  it('D89 ruling: `?render` on a Mermaid version is a sandboxed page with the inlined bundle; other kinds ignore it', async () => {
    await mkdir(path.join(tmp, 'vendor'), { recursive: true });
    await writeFile(path.join(tmp, 'vendor', 'mermaid.min.js'), 'globalThis.mermaid = { stub: "</script>" };');
    const diagram = (await agent('POST', '/agent/v1/artifacts', { title: 'Flow <1>', kind: 'mermaid', content: 'graph TD; A-->B<script>' })).body as ArtifactSaveResult;
    const page = await ui('GET', `/api/sessions/${session}/artifacts/${diagram.artifact.id}/versions/1/raw?render`);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    // D180: in the HTML result's frame document (it cannot leave), never cached.
    expect(page.headers['content-security-policy']).toBe(HTML_FRAME_CSP);
    expect(page.headers['cache-control']).toBe('no-cache');
    const frame = String(page.body);
    expect(frame).toContain('<title>Flow &lt;1&gt;</title>');
    const html = JSON.parse(/<script type="application\/json" id="page"[^>]*>([\s\S]*?)<\/script>/.exec(frame)?.[1] ?? '""') as string;
    expect(html).toContain('<title>Flow &lt;1&gt;</title>');
    expect(html).toContain('<pre id="src">graph TD; A--&gt;B&lt;script&gt;</pre>');
    expect(html).toContain('globalThis.mermaid = { stub: "<\\/script>" };');
    expect(html).toContain("securityLevel: 'strict'");
    // Download stays the source (.mmd), plain text.
    const source = await ui('GET', `/api/sessions/${session}/artifacts/${diagram.artifact.id}/versions/1/raw?download&render`);
    expect(source.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(source.headers['content-disposition']).toContain('.mmd');
    const md = ((await ui('GET', `/api/sessions/${session}/artifacts`)).body as Artifact[]).find((a) => a.kind === 'markdown')!;
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${md.id}/versions/1/raw?render`)).headers['content-type']).toBe('text/plain; charset=utf-8');
  });

  it('the agent lists and reads; the routes need the session\'s own token', async () => {
    const list = await agent('GET', '/agent/v1/artifacts');
    expect(list.status).toBe(200);
    const plan = (list.body as Artifact[]).find((a) => a.title === 'Release plan v2')!;
    expect(((await agent('GET', `/agent/v1/artifacts/${plan.id}?version=1`)).body as ArtifactDetail).version.content).toBe('# Plan\n\n1. Ship\n');
    const forged = await app.inject({ method: 'GET', url: '/agent/v1/artifacts', headers: { host: HOST, authorization: `Bearer ${agentTokenFor(token, other)}`, [AGENT_SESSION_HEADER]: session } });
    expect(forged.statusCode).toBe(401);
  });
});

describe('D126 · pdf artifacts', () => {
  let pdfId = '';

  it('the agent saves a PDF from path: a file in the data folder, application/pdf, the title indexed for search', async () => {
    const saved = await agent('POST', '/agent/v1/artifacts', { title: 'Quarterly report', kind: 'pdf', path: 'report.pdf' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const result = saved.body as ArtifactSaveResult;
    expect(result).toMatchObject({ version: 1, created: true, artifact: { kind: 'pdf', title: 'Quarterly report', size: PDF.length, language: null } });
    pdfId = result.artifact.id;
    expect(await readdir(path.join(tmp, 'artifacts', pdfId))).toEqual(['1.pdf']);
    const detail = (await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}`)).body as ArtifactDetail;
    expect(detail.version).toMatchObject({ n: 1, content: null, size: PDF.length });
    // D97: the title is in the search index (no text is extracted from the PDF).
    const item = await store.db.prepare("SELECT title, body FROM search_items WHERE kind = 'artifact' AND ref = ?").get(pdfId);
    expect(item).toEqual({ title: 'Quarterly report', body: '' });
  });

  it('refuses a PDF without path, a file that is not a PDF and one over 100 MB', async () => {
    for (const [body, status, words] of [
      [{ title: 'x', kind: 'pdf', content: '%PDF-1.4' }, 422, 'needs path'],
      [{ title: 'x', kind: 'pdf', path: 'fake.pdf' }, 422, 'not a PDF'],
      [{ title: 'x', kind: 'pdf', path: 'shot.png' }, 422, 'not a PDF'],
      [{ title: 'x', kind: 'pdf', path: 'huge.pdf' }, 413, 'larger than 100 MB'],
    ] as const) {
      const refused = await agent('POST', '/agent/v1/artifacts', body);
      expect(refused.status, JSON.stringify(body)).toBe(status);
      expect(String((refused.body as { message: string }).message), JSON.stringify(body)).toContain(words);
    }
    // The developer's Save as artifact cannot give a path, so cannot save a PDF.
    expect((await ui('POST', `/api/sessions/${session}/artifacts`, { title: 'x', kind: 'pdf', content: '%PDF-1.4' })).status).toBe(422);
    // A new version keeps its kind both ways.
    expect((await agent('POST', '/agent/v1/artifacts', { id: pdfId, title: 'x', kind: 'image', path: 'shot.png' })).status).toBe(422);
  });

  it('serves a PDF inline as application/pdf with nosniff, under a CSP without sandbox; ?download names it .pdf', async () => {
    const raw = await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}/versions/1/raw`);
    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('application/pdf');
    expect(raw.headers['content-disposition']).toMatch(/^inline; filename="Quarterly report.pdf"/);
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.headers['content-security-policy']).toBe(PDF_ARTIFACT_CSP);
    expect(PDF_ARTIFACT_CSP).not.toContain('sandbox');
    expect(PDF_ARTIFACT_CSP).toContain("frame-ancestors 'self'");
    expect(Buffer.compare(raw.raw, PDF)).toBe(0);
    const download = await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}/versions/1/raw?download`);
    expect(download.headers['content-type']).toBe('application/pdf');
    expect(download.headers['content-disposition']).toContain('attachment; filename="Quarterly report.pdf"');
    // `?render` is Mermaid's only.
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}/versions/1/raw?render`)).headers['content-type']).toBe('application/pdf');
  });

  it('a new version is a new file; each version keeps its bytes', async () => {
    const again = await agent('POST', '/agent/v1/artifacts', { id: pdfId, title: 'Quarterly report', kind: 'pdf', path: 'report-v2.pdf' });
    expect(again.body).toMatchObject({ version: 2, created: false, artifact: { id: pdfId, versions: 2, size: PDF_V2.length } });
    expect((await readdir(path.join(tmp, 'artifacts', pdfId))).sort()).toEqual(['1.pdf', '2.pdf']);
    expect(Buffer.compare((await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}/versions/1/raw`)).raw, PDF)).toBe(0);
    expect(Buffer.compare((await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}/versions/2/raw`)).raw, PDF_V2)).toBe(0);
    const detail = (await ui('GET', `/api/sessions/${session}/artifacts/${pdfId}?version=1`)).body as ArtifactDetail;
    expect(detail.versionList.map((v) => v.size)).toEqual([PDF.length, PDF_V2.length]);
    expect(((await ui('GET', '/api/artifacts?kind=pdf')).body as ArtifactListItem[]).map((a) => a.id)).toEqual([pdfId]);
  });

  it('delete removes the versions and the files', async () => {
    expect((await ui('DELETE', `/api/sessions/${session}/artifacts/${pdfId}`)).status).toBe(204);
    expect(await readdir(path.join(tmp, 'artifacts'))).not.toContain(pdfId);
    expect(await store.artifacts.versions(pdfId)).toEqual([]);
    expect(await store.db.prepare("SELECT 1 FROM search_items WHERE kind = 'artifact' AND ref = ?").get(pdfId)).toBeUndefined();
  });
});

describe('D89 · the Artifacts page and delete', () => {
  it('lists every session\'s artifacts with their session; filters by kind, session and text', async () => {
    await ui('POST', `/api/sessions/${other}/artifacts`, { title: 'Coverage', kind: 'csv', content: 'a\n1\n' });
    const all = (await ui('GET', '/api/artifacts')).body as ArtifactListItem[];
    expect(all[0]).toMatchObject({ title: 'Coverage', sessionId: other, sessionName: 'qa-pay', sessionTitle: 'QA of pay' });
    expect(((await ui('GET', '/api/artifacts?kind=csv')).body as ArtifactListItem[]).map((a) => a.title)).toEqual(['Coverage', 'T']);
    expect(((await ui('GET', `/api/artifacts?session=${other}`)).body as ArtifactListItem[]).map((a) => a.title)).toEqual(['Coverage']);
    expect(((await ui('GET', '/api/artifacts?q=qa%20of')).body as ArtifactListItem[]).map((a) => a.title)).toEqual(['Coverage']);
    expect(((await ui('GET', '/api/artifacts?kind=nope')).body as ArtifactListItem[])).toEqual([]);
    expect(filterArtifacts(all, { kind: 'markdown,code' }).map((a) => a.kind).every((kind) => kind === 'markdown' || kind === 'code')).toBe(true);
  });

  it('deletes an artifact with its versions and files', async () => {
    const list = (await ui('GET', `/api/sessions/${session}/artifacts`)).body as Artifact[];
    const image = list.find((a) => a.kind === 'image')!;
    const before = events.length;
    expect((await ui('DELETE', `/api/sessions/${session}/artifacts/${image.id}`)).status).toBe(204);
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${image.id}`)).status).toBe(404);
    expect(await readdir(path.join(tmp, 'artifacts'))).not.toContain(image.id);
    expect(events.slice(before)).toEqual([{ sessionId: session, artifactId: image.id, change: 'deleted' }]);
    expect((await ui('DELETE', `/api/sessions/${session}/artifacts/${image.id}`)).status).toBe(404);
  });

  it('an artifact outlives its session (no session any more)', async () => {
    await store.sessions.delete(other);
    const all = (await ui('GET', '/api/artifacts')).body as ArtifactListItem[];
    expect(all.find((a) => a.title === 'Coverage')).toMatchObject({ sessionId: null, sessionName: null });
  });
  it('deletes an artifact without a session by its id (DELETE /api/artifacts/{id}): versions, files and the event', async () => {
    // An image artifact (a file in the data folder) whose session then goes.
    const gone = (await store.sessions.create({ name: 'old-run', claudeSessionId: '00000000-0000-4000-8000-000000000003', root: work, cwd: work })).id;
    const image = await agent('POST', '/agent/v1/artifacts', { title: 'Old screen', kind: 'image', path: 'shot.png' }, gone);
    expect(image.status).toBe(201);
    const imageId = (image.body as ArtifactSaveResult).artifact.id;
    await agent('POST', '/agent/v1/artifacts', { id: imageId, title: 'Old screen', kind: 'image', path: 'shot.png' }, gone);
    expect(await readdir(path.join(tmp, 'artifacts', imageId))).toEqual(['1.png', '2.png']);
    await store.sessions.delete(gone);
    const before = events.length;
    expect((await ui('DELETE', `/api/artifacts/${imageId}`)).status).toBe(204);
    expect(await readdir(path.join(tmp, 'artifacts'))).not.toContain(imageId);
    expect(await store.artifacts.get(imageId)).toBeNull();
    expect(await store.artifacts.versions(imageId)).toEqual([]);
    expect(events.slice(before)).toEqual([{ sessionId: null, artifactId: imageId, change: 'deleted' }]);
    const coverage = ((await ui('GET', '/api/artifacts')).body as ArtifactListItem[]).find((a) => a.title === 'Coverage')!;
    expect((await ui('DELETE', `/api/artifacts/${coverage.id}`)).status).toBe(204);
    expect(((await ui('GET', '/api/artifacts')).body as ArtifactListItem[]).map((a) => a.title)).not.toContain('Coverage');
    // Gone already, never one, not an id.
    expect((await ui('DELETE', `/api/artifacts/${imageId}`)).body).toMatchObject({ error: 'not-found' });
    expect((await ui('DELETE', '/api/artifacts/0123456789')).status).toBe(404);
    expect((await ui('DELETE', '/api/artifacts/..%2Fsecret')).status).toBe(404);
  });

  it('refuses an artifact whose session exists (409, its session\'s route deletes it); that route is unchanged', async () => {
    const list = (await ui('GET', `/api/sessions/${session}/artifacts`)).body as Artifact[];
    const kept = list[0]!;
    const before = events.length;
    const refused = await ui('DELETE', `/api/artifacts/${kept.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'has-session' });
    expect((refused.body as { message: string }).message).toContain(`DELETE /api/sessions/${session}/artifacts/${kept.id}`);
    expect(events.length).toBe(before);
    expect((await ui('GET', `/api/sessions/${session}/artifacts/${kept.id}`)).status).toBe(200);
    expect((await ui('DELETE', `/api/sessions/${session}/artifacts/${kept.id}`)).status).toBe(204);
    expect(events.slice(before)).toEqual([{ sessionId: session, artifactId: kept.id, change: 'deleted' }]);
  });

  it('D200: opening and an agent reading are stamped apart; reading the bytes, a list or the detail stamps nothing', async () => {
    const id = ((await agent('POST', '/agent/v1/artifacts', { title: 'Seen', kind: 'markdown', content: 'x' })).body as ArtifactSaveResult).artifact.id;
    const row = async () => ((await ui('GET', '/api/artifacts')).body as ArtifactListItem[]).find((entry) => entry.id === id) as ArtifactListItem;
    await ui('GET', `/api/sessions/${session}/artifacts/${id}`);
    await ui('GET', `/api/sessions/${session}/artifacts/${id}/versions/1/raw`);
    const fresh = await row();
    expect(fresh).toMatchObject({ openedAt: null, agentReadAt: null });

    expect((await ui('POST', `/api/sessions/${session}/artifacts/${id}/opened`)).status).toBe(204);
    expect(events.at(-1)).toEqual({ sessionId: session, artifactId: id, change: 'accessed' });
    const opened = await row();
    expect(Date.parse(opened.openedAt as string)).toBeGreaterThan(Date.parse(fresh.updatedAt));
    expect(opened).toMatchObject({ agentReadAt: null, updatedAt: fresh.updatedAt });

    expect((await agent('GET', `/agent/v1/artifacts/${id}`)).status).toBe(200);
    const read = await row();
    expect(Date.parse(read.agentReadAt as string)).toBeGreaterThan(Date.parse(opened.openedAt as string));
    expect(read.openedAt).toBe(opened.openedAt);

    // Another session's id, an unknown one: refused. A paired machine and a paired device may say it.
    expect((await ui('POST', `/api/sessions/${other}/artifacts/${id}/opened`)).status).toBe(404);
    expect(peerApiAllowed('POST', `/api/sessions/${session}/artifacts/${id}/opened`)).toBe(true);
    expect(matchesRule(DEVICE_ALLOWED, 'POST', `/api/sessions/${session}/artifacts/${id}/opened`)).toBe(true);
    await ui('DELETE', `/api/sessions/${session}/artifacts/${id}`);
  });

  it('a paired machine and a paired device may delete one without a session', () => {
    expect(peerApiAllowed('DELETE', '/api/artifacts/a1b2c3d4e5')).toBe(true);
    expect(peerApiAllowed('DELETE', '/api/artifacts/r~abcdefghijkl~a1b2c3d4e5')).toBe(false);
    expect(matchesRule(DEVICE_ALLOWED, 'DELETE', '/api/artifacts/a1b2c3d4e5')).toBe(true);
  });
});
