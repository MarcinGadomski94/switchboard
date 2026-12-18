#!/usr/bin/env node
/**
 * tools/fake-gh: a stand-in for the GitHub CLI so tests never call the real `gh`
 * or the network (AGENTS.md). Started through an argv prefix (`command.ts` →
 * `fakeGhCommand()`, the `SWITCHBOARD_GH_BIN` JSON-array form). Surface:
 * `docs/worktrees.md` → *Fake gh*.
 *
 * - `gh --version` → a version line, exit 0.
 * - `gh auth status` → exit 0, or exit 1 with gh's signed-out text when `FAKE_GH_SIGNED_OUT=1`.
 * - `gh pr view [<branch>|<number>] --json <fields>` → the entry for that selector in the
 *   JSON file named by `FAKE_GH_PRS` (`{"<branch or number>": {number, state, url, headRefOid, …}}`,
 *   re-read on every call), printed as compact JSON with only the requested fields;
 *   no entry → gh's `no pull requests found for branch "<b>"` on stderr, exit 1. Without a
 *   selector the branch checked out in the cwd is used. D47: a key `<repo>:<branch>` (the
 *   folder name of the cwd's repository, its main checkout for a worktree) wins over
 *   `<branch>`, so each repo can have its own PR for the same branch name. `FAKE_GH_FAIL=<text>` makes every
 *   `pr` command print that text to stderr and exit 1 (a network or auth failure).
 * - D55: `gh release view --repo <r> --json <fields>` → the JSON file named by
 *   `FAKE_GH_RELEASE` (gh's `release view` shape: tagName, name, body, assets,
 *   publishedAt, isDraft, isPrerelease, url), only the requested fields; no file →
 *   `release not found`, exit 1. `gh release download <tag> --repo <r> --pattern
 *   <name> --dir <dir> [--clobber]` copies `<FAKE_GH_RELEASE_DIR>/<name>` into
 *   `<dir>`; a missing file → `no assets match the file pattern`, exit 1.
 *   `FAKE_GH_RELEASE_FAIL=<text>` makes every `release` command fail with that text.
 * - D79: `gh pr create --base <b> --head <h> --title <t> --body <x>` → adds
 *   `{number, state: "OPEN", url, headRefName, baseRefName, title}` under `<h>` (under
 *   `<repo>:<h>` when the file already has repo keys) to the `FAKE_GH_PRS` file (number =
 *   the highest + 1) and prints its URL `https://github.com/fake/<repo>/pull/<n>`, exit 0;
 *   an open entry for `<h>` → gh's `a pull request for branch "<h>" into branch "<b>" already
 *   exists:` + its URL, exit 1. `FAKE_GH_FAIL` fails it like every `pr` command.
 * - D109: `gh pr view` answers whatever fields the `FAKE_GH_PRS` entry carries, so a test gives a
 *   PR its `statusCheckRollup` (CheckRuns with `name`, `status`, `conclusion`, `detailsUrl`
 *   `…/actions/runs/<run>/job/<job>`), `reviewDecision`, `mergeable`, `isDraft`, `headRefOid`.
 * - D109: `gh pr merge <number|branch> --squash|--merge|--rebase` → the entry must be `OPEN`: it
 *   becomes `MERGED` (with `mergedWith: <method>`) in the `FAKE_GH_PRS` file, exit 0; not open →
 *   gh's `Pull request #n is not mergeable`, exit 1; none → `no pull requests found`, exit 1.
 *   `FAKE_GH_MERGE_FAIL=<text>` (and `FAKE_GH_FAIL`) make it fail with that text.
 * - D109: `gh run view <run> --log-failed [--job <job>]` → the file `<FAKE_GH_RUN_LOGS>/<run>.log`
 *   (or `<run>-<job>.log` when that exists), printed as is; none → `could not find any workflow
 *   run with ID <run>`, exit 1.
 * - D109: `gh repo view [--json <fields>]` → the entry of the cwd's repo folder in the JSON file
 *   named by `FAKE_GH_REPO` (`{"<repo>": {nameWithOwner, viewerDefaultMergeMethod}, "*": {…}}`),
 *   else `{"nameWithOwner": "fake/<repo>", "viewerDefaultMergeMethod": "MERGE"}`; outside a repo,
 *   `not a git repository`, exit 1.
 * - D109: `gh issue list --repo <owner/repo> [--state open] [--label <l>] [--assignee @me]
 *   [--limit <n>] --json <fields>` → the repo's list in the JSON file named by `FAKE_GH_ISSUES`
 *   (`{"<owner/repo>": [{number, title, body, url, labels: [{name}], assignees: [{login}], state}]}`),
 *   filtered (`@me` = `fake-gh`, the account `auth status` names; state `OPEN` by default),
 *   cut to the limit (default 30), only the requested fields; an unknown repo → gh's `Could not
 *   resolve to a Repository`, exit 1. `FAKE_GH_ISSUES_FAIL=<text>` fails it.
 * - `gh api repos/{owner}/{repo}/check-runs/<id>/annotations` → the file `<FAKE_GH_ANNOTATIONS>/<id>.json`
 *   (a JSON array of annotations, `[{"message": …}]`), else `[]`; `FAKE_GH_FAIL=<text>` fails it like the other calls.
 * - anything else → `unknown command`, exit 1.
 * - `FAKE_GH_LOG=<file>` appends `{"argv":[…],"cwd":"…"}` per call.
 */
import { spawn } from 'node:child_process';
import { appendFile, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);

function write(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((resolve) => stream.write(text, () => resolve()));
}

async function finish(code: number, out = '', err = ''): Promise<never> {
  if (out) await write(process.stdout, out);
  if (err) await write(process.stderr, err);
  process.exit(code);
}

function currentBranch(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 && out.trim() !== '' ? out.trim() : null));
  });
}

/** D47: the folder name of the repository `cwd` belongs to (the main checkout's, also from a worktree), else `null`. */
function repoName(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      const dir = out.trim();
      if (code !== 0 || dir === '') return resolve(null);
      // `<repo>/.git` → `<repo>`; a bare repository is its own folder.
      resolve(path.basename(path.basename(dir) === '.git' ? path.dirname(dir) : dir));
    });
  });
}

async function loadPullRequests(): Promise<Record<string, Record<string, unknown>>> {
  const file = process.env['FAKE_GH_PRS'];
  if (!file) return {};
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, Record<string, unknown>>) : {};
  } catch {
    return {};
  }
}

async function prView(args: string[]): Promise<never> {
  let selector: string | null = null;
  let fields: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--json') {
      fields = (args[++i] ?? '').split(',').filter(Boolean);
    } else if (arg.startsWith('--json=')) {
      fields = arg.slice('--json='.length).split(',').filter(Boolean);
    } else if (arg.startsWith('-')) {
      return finish(1, '', `unknown flag: ${arg}\n`);
    } else if (selector === null) {
      selector = arg;
    } else {
      return finish(1, '', `accepts at most 1 arg(s), received ${args.length}\n`);
    }
  }
  if (!fields || fields.length === 0) return finish(1, '', 'fake-gh only supports `pr view --json <fields>`\n');
  const failure = process.env['FAKE_GH_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  const branch = selector ?? (await currentBranch(process.cwd()));
  if (branch === null) return finish(1, '', 'could not determine current branch\n');
  const prs = await loadPullRequests();
  const repo = Object.keys(prs).some((key) => key.includes(':')) ? await repoName(process.cwd()) : null;
  const entry =
    (repo !== null ? prs[`${repo}:${branch}`] : undefined) ??
    prs[branch] ?? (/^\d+$/.test(branch) ? Object.values(prs).find((pr) => pr['number'] === Number(branch)) : undefined);
  if (!entry) {
    return finish(1, '', /^\d+$/.test(branch) ? `GraphQL: Could not resolve to a PullRequest with the number of ${branch}.\n` : `no pull requests found for branch "${branch}"\n`);
  }
  const picked: Record<string, unknown> = {};
  for (const field of fields) if (field in entry) picked[field] = entry[field];
  return finish(0, `${JSON.stringify(picked)}\n`);
}

/** D79: `gh pr create --base <b> --head <h> --title <t> --body <x>` into the `FAKE_GH_PRS` file. */
async function prCreate(args: string[]): Promise<never> {
  const failure = process.env['FAKE_GH_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  const base = option(args, '--base');
  const head = option(args, '--head') ?? (await currentBranch(process.cwd()));
  const title = option(args, '--title');
  if (!base || !head || title === null || option(args, '--body') === null) return finish(1, '', 'fake-gh only supports `pr create --base <b> --head <h> --title <t> --body <x>`\n');
  const file = process.env['FAKE_GH_PRS'];
  const prs = await loadPullRequests();
  const repo = (await repoName(process.cwd())) ?? 'repo';
  const key = Object.keys(prs).some((name) => name.includes(':')) ? `${repo}:${head}` : head;
  const existing = prs[key];
  if (existing && existing['state'] === 'OPEN') {
    return finish(1, '', `a pull request for branch "${head}" into branch "${base}" already exists:\n${String(existing['url'])}\n`);
  }
  const number = Math.max(0, ...Object.values(prs).map((pr) => (typeof pr['number'] === 'number' ? pr['number'] : 0))) + 1;
  const url = `https://github.com/fake/${repo}/pull/${number}`;
  prs[key] = { number, state: 'OPEN', url, headRefName: head, baseRefName: base, title };
  if (file) await writeFile(file, JSON.stringify(prs));
  return finish(0, `${url}\n`);
}

/** D109: the entry `pr merge` / `pr view` name: a repo key, a branch, or a number. */
function findEntry(prs: Record<string, Record<string, unknown>>, repo: string | null, selector: string): string | null {
  if (repo !== null && prs[`${repo}:${selector}`]) return `${repo}:${selector}`;
  if (prs[selector]) return selector;
  if (/^\d+$/.test(selector)) {
    const found = Object.entries(prs).find(([key, pr]) => pr['number'] === Number(selector) && (repo === null || !key.includes(':') || key.startsWith(`${repo}:`)));
    return found ? found[0] : null;
  }
  return null;
}

/** D109: `gh pr merge <number|branch> --squash|--merge|--rebase`. */
async function prMerge(args: string[]): Promise<never> {
  const failure = process.env['FAKE_GH_MERGE_FAIL'] ?? process.env['FAKE_GH_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  const method = args.includes('--squash') ? 'squash' : args.includes('--rebase') ? 'rebase' : args.includes('--merge') ? 'merge' : null;
  const selector = args.find((arg) => !arg.startsWith('-')) ?? (await currentBranch(process.cwd()));
  if (method === null || selector === null) return finish(1, '', 'fake-gh only supports `pr merge <number|branch> --squash|--merge|--rebase`\n');
  const file = process.env['FAKE_GH_PRS'];
  const prs = await loadPullRequests();
  const repo = Object.keys(prs).some((key) => key.includes(':')) ? await repoName(process.cwd()) : null;
  const key = findEntry(prs, repo, selector);
  const entry = key ? prs[key] : undefined;
  if (!key || !entry) return finish(1, '', `no pull requests found for branch "${selector}"\n`);
  if (entry['state'] !== 'OPEN') return finish(1, '', `Pull request #${String(entry['number'])} is not mergeable: it is ${String(entry['state']).toLowerCase()}\n`);
  prs[key] = { ...entry, state: 'MERGED', mergedWith: method };
  if (file) await writeFile(file, JSON.stringify(prs));
  return finish(0, `✓ Merged pull request #${String(entry['number'])}\n`);
}

/** D109: `gh run view <run> --log-failed [--job <job>]` from `FAKE_GH_RUN_LOGS`. */
async function runView(args: string[]): Promise<never> {
  const run = args.find((arg) => /^\d+$/.test(arg));
  if (!run || !args.includes('--log-failed')) return finish(1, '', 'fake-gh only supports `run view <run> --log-failed [--job <job>]`\n');
  const job = option(args, '--job');
  const dir = process.env['FAKE_GH_RUN_LOGS'];
  if (dir) {
    for (const name of [...(job ? [`${run}-${job}.log`] : []), `${run}.log`]) {
      try {
        return finish(0, await readFile(path.join(dir, name), 'utf8'));
      } catch {
        // Next candidate.
      }
    }
  }
  return finish(1, '', `could not find any workflow run with ID ${run}\n`);
}

/** `gh api repos/{owner}/{repo}/check-runs/<id>/annotations` from `FAKE_GH_ANNOTATIONS`. */
async function annotations(id: string): Promise<never> {
  const failure = process.env['FAKE_GH_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  try {
    return finish(0, await readFile(path.join(process.env['FAKE_GH_ANNOTATIONS'] ?? '', `${id}.json`), 'utf8'));
  } catch {
    return finish(0, '[]\n');
  }
}

/** D109: `gh repo view [--json <fields>]` for the cwd's repo. */
async function repoView(args: string[]): Promise<never> {
  const repo = await repoName(process.cwd());
  if (repo === null) return finish(1, '', 'failed to run git: fatal: not a git repository (or any of the parent directories): .git\n');
  let entry: Record<string, unknown> = { nameWithOwner: `fake/${repo}`, viewerDefaultMergeMethod: 'MERGE' };
  const file = process.env['FAKE_GH_REPO'];
  if (file) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Record<string, Record<string, unknown>>;
      entry = parsed[repo] ?? parsed['*'] ?? entry;
    } catch {
      // No usable file: the default.
    }
  }
  const fields = (option(args, '--json') ?? '').split(',').filter(Boolean);
  const picked: Record<string, unknown> = {};
  for (const field of fields) if (field in entry) picked[field] = entry[field];
  return finish(0, `${JSON.stringify(fields.length > 0 ? picked : entry)}\n`);
}

/** D109: `gh issue list --repo <r> …` from `FAKE_GH_ISSUES`. */
async function issueList(args: string[]): Promise<never> {
  const failure = process.env['FAKE_GH_ISSUES_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  const repo = option(args, '--repo');
  if (!repo) return finish(1, '', 'fake-gh only supports `issue list --repo <owner/repo>`\n');
  let all: Record<string, Array<Record<string, unknown>>> = {};
  try {
    all = JSON.parse(await readFile(process.env['FAKE_GH_ISSUES'] ?? '', 'utf8')) as Record<string, Array<Record<string, unknown>>>;
  } catch {
    all = {};
  }
  const list = all[repo];
  if (!Array.isArray(list)) return finish(1, '', `GraphQL: Could not resolve to a Repository with the name '${repo}'. (repository)\n`);
  const state = (option(args, '--state') ?? 'open').toUpperCase();
  const label = option(args, '--label');
  const assignee = option(args, '--assignee');
  const limit = Number(option(args, '--limit') ?? '30');
  const fields = (option(args, '--json') ?? '').split(',').filter(Boolean);
  const names = (value: unknown, key: string): string[] => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'object' && entry !== null ? String((entry as Record<string, unknown>)[key] ?? '') : '')) : []);
  const matched = list
    .filter((issue) => state === 'ALL' || String(issue['state'] ?? 'OPEN').toUpperCase() === state)
    .filter((issue) => label === null || names(issue['labels'], 'name').includes(label))
    .filter((issue) => assignee === null || names(issue['assignees'], 'login').includes(assignee === '@me' ? 'fake-gh' : assignee))
    .slice(0, Number.isInteger(limit) && limit > 0 ? limit : 30)
    .map((issue) => {
      if (fields.length === 0) return issue;
      const picked: Record<string, unknown> = {};
      for (const field of fields) if (field in issue) picked[field] = issue[field];
      return picked;
    });
  return finish(0, `${JSON.stringify(matched)}\n`);
}

function option(args: readonly string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index !== -1) return args[index + 1] ?? null;
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

/** D55: `gh release view` / `gh release download` from `FAKE_GH_RELEASE` / `FAKE_GH_RELEASE_DIR`. */
async function release(command: string | undefined, args: string[]): Promise<never> {
  const failure = process.env['FAKE_GH_RELEASE_FAIL'];
  if (failure) return finish(1, '', `${failure}\n`);
  if (command === 'view') {
    const fields = (option(args, '--json') ?? '').split(',').filter(Boolean);
    const file = process.env['FAKE_GH_RELEASE'];
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(await readFile(file ?? '', 'utf8')) as Record<string, unknown>;
    } catch {
      return finish(1, '', 'release not found\n');
    }
    const picked: Record<string, unknown> = {};
    for (const field of fields) if (field in entry) picked[field] = entry[field];
    return finish(0, `${JSON.stringify(fields.length > 0 ? picked : entry)}\n`);
  }
  if (command === 'download') {
    const pattern = option(args, '--pattern');
    const dir = option(args, '--dir') ?? process.cwd();
    const source = process.env['FAKE_GH_RELEASE_DIR'];
    if (!pattern || !source) return finish(1, '', 'no assets match the file pattern\n');
    try {
      await copyFile(path.join(source, pattern), path.join(dir, pattern));
    } catch {
      return finish(1, '', 'no assets match the file pattern\n');
    }
    return finish(0);
  }
  return finish(1, '', `unknown command "release ${command ?? ''}" for "gh"\n`);
}

/** D190: the fake sign-in of one GH_CONFIG_DIR. */
interface FakeAuth {
  readonly login: string;
  readonly name: string | null;
  readonly id: number;
  readonly token: string;
}

async function readAuth(dir: string): Promise<FakeAuth | null> {
  try {
    return JSON.parse(await readFile(path.join(dir, 'fake-auth.json'), 'utf8')) as FakeAuth;
  } catch {
    return null;
  }
}

async function writeAuth(dir: string, auth: FakeAuth): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'fake-auth.json'), JSON.stringify(auth));
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => (text += chunk));
    process.stdin.on('end', () => resolve(text));
    process.stdin.on('error', () => resolve(text));
  });
}

/**
 * D190 · `gh auth …` with `GH_CONFIG_DIR` (docs/worktrees.md → *Fake gh*):
 * - `auth login --web …` prints gh's device-code lines (`FAKE_GH_DEVICE_CODE`, default `ABCD-1234`) on
 *   stderr, waits `FAKE_GH_LOGIN_DELAY_MS` (default 200), then signs in as `FAKE_GH_LOGIN` (default
 *   `octo-fake`, id `FAKE_GH_USER_ID` default 4242, name `FAKE_GH_NAME` default `Octo Fake`) with the
 *   token `FAKE_GH_TOKEN` (default `gho_fake…`); `FAKE_GH_LOGIN_FAIL=<text>` fails it; `FAKE_GH_LOGIN_HANG=1` never ends.
 * - `auth login --with-token …` reads the token from stdin (appended to `FAKE_GH_STDIN_LOG` when set) and
 *   signs in as the account `FAKE_GH_TOKENS` (a JSON file `{ "<token>": {login, name, id} }`) maps it to,
 *   else `octo-fake`.
 * - `auth status` → signed in or not; `auth token` → the token; `auth logout` → signed out;
 *   `auth git-credential get` → `username=<login>` + `password=<token>`.
 */
async function configAuth(dir: string, command: string | undefined, args: readonly string[]): Promise<never> {
  // As gh: a token in the environment wins over the folder's sign-in (D190 removes these variables).
  const envToken = process.env['GH_TOKEN'] ?? process.env['GITHUB_TOKEN'];
  if (envToken && (command === 'token' || command === 'status')) return finish(0, command === 'token' ? `${envToken}\n` : 'github.com\n  ✓ Logged in to github.com account env-token (GH_TOKEN)\n');
  const auth = await readAuth(dir);
  if (command === 'login') {
    if (args.includes('--with-token')) {
      const token = (await readStdin()).trim();
      // D190 tests: a slow import (a Disconnect can come in meanwhile).
      await new Promise((resolve) => setTimeout(resolve, Number(process.env['FAKE_GH_WITH_TOKEN_DELAY_MS'] ?? 0)));
      const stdinLog = process.env['FAKE_GH_STDIN_LOG'];
      if (stdinLog) await appendFile(stdinLog, `${JSON.stringify({ dir, token })}\n`);
      if (!/^[A-Za-z0-9_]{10,}$/.test(token)) return finish(1, '', 'error validating token: HTTP 401: Bad credentials\n');
      let account: { login: string; name: string | null; id: number } = { login: 'octo-fake', name: 'Octo Fake', id: 4242 };
      const map = process.env['FAKE_GH_TOKENS'];
      if (map) {
        try {
          const known = (JSON.parse(await readFile(map, 'utf8')) as Record<string, { login: string; name: string | null; id: number }>)[token];
          if (known) account = known;
        } catch {
          // No map: the default account.
        }
      }
      await writeAuth(dir, { ...account, token });
      return finish(0);
    }
    // `FAKE_GH_LOGIN_NO_CODE=<text>`: prints that (or nothing when empty) and no code, then waits (a gh that never shows one).
    if (process.env['FAKE_GH_LOGIN_NO_CODE'] !== undefined) {
      if (process.env['FAKE_GH_LOGIN_NO_CODE']) process.stderr.write(`${process.env['FAKE_GH_LOGIN_NO_CODE']}\n`);
      // A pending promise alone would let the process exit: keep it alive until it is killed.
      setInterval(() => undefined, 60_000);
      await new Promise(() => undefined);
    }
    process.stderr.write(`! First copy your one-time code: ${process.env['FAKE_GH_DEVICE_CODE'] ?? 'ABCD-1234'}\nOpen this URL to continue in your web browser: https://github.com/login/device\n`);
    if (process.env['FAKE_GH_LOGIN_HANG'] === '1') {
      await new Promise(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, Number(process.env['FAKE_GH_LOGIN_DELAY_MS'] ?? 200)));
    if (process.env['FAKE_GH_LOGIN_FAIL']) return finish(1, '', `${process.env['FAKE_GH_LOGIN_FAIL']}\n`);
    const login = process.env['FAKE_GH_LOGIN'] ?? 'octo-fake';
    await writeAuth(dir, { login, name: process.env['FAKE_GH_NAME'] ?? 'Octo Fake', id: Number(process.env['FAKE_GH_USER_ID'] ?? 4242), token: process.env['FAKE_GH_TOKEN'] ?? 'gho_fakeTokenForTests0123456789' });
    return finish(0, '', `✓ Authentication complete.\n✓ Logged in as ${login}\n`);
  }
  if (command === 'status') {
    if (!auth) return finish(1, '', 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n');
    return finish(0, `github.com\n  ✓ Logged in to github.com account ${auth.login} (${dir})\n`);
  }
  if (command === 'token') {
    if (!auth) return finish(1, '', 'no oauth token found for github.com\n');
    return finish(0, `${auth.token}\n`);
  }
  if (command === 'logout') {
    if (!auth) return finish(1, '', 'not logged in to any hosts\n');
    await rm(path.join(dir, 'fake-auth.json'), { force: true });
    return finish(0, '', `✓ Logged out of github.com account ${auth.login}\n`);
  }
  if (command === 'git-credential') {
    if (!auth) return finish(1);
    return finish(0, `protocol=https\nhost=github.com\nusername=${auth.login}\npassword=${auth.token}\n`);
  }
  return finish(1, '', `unknown command "auth ${command ?? ''}" for "gh"\n`);
}

async function main(): Promise<never> {
  const args = process.argv.slice(2);
  const logFile = process.env['FAKE_GH_LOG'];
  if (logFile) await appendFile(logFile, `${JSON.stringify({ argv: args, cwd: process.cwd(), ...(process.env['GH_CONFIG_DIR'] ? { ghConfigDir: process.env['GH_CONFIG_DIR'] } : {}) })}\n`);
  const [first, second, ...rest] = args;
  if (first === '--version') return finish(0, 'gh version 0.0.0-fake (fake-gh)\n');
  // D190: with GH_CONFIG_DIR, the sign-in lives in that folder (`fake-auth.json`), as gh's own would.
  const configDir = process.env['GH_CONFIG_DIR'];
  if (configDir && first === 'auth') return configAuth(configDir, second, rest);
  if (configDir && first === 'api' && second === 'user') {
    const auth = await readAuth(configDir);
    if (!auth) return finish(1, '', 'gh: To get started with GitHub CLI, please run:  gh auth login\n');
    return finish(0, `${JSON.stringify({ login: auth.login, name: auth.name, id: auth.id, email: null })}\n`);
  }
  if (first === 'auth' && second === 'status') {
    if (process.env['FAKE_GH_SIGNED_OUT'] === '1') {
      return finish(1, '', 'You are not logged into any GitHub hosts. To log in, run: gh auth login\n');
    }
    return finish(0, 'github.com\n  ✓ Logged in to github.com account fake-gh (keyring)\n');
  }
  const annotated = first === 'api' ? /^repos\/[^/]+\/[^/]+\/check-runs\/(\d+)\/annotations$/.exec(second ?? '') : null;
  if (annotated) return annotations(annotated[1] as string);
  if (first === 'pr' && second === 'view') return prView(rest);
  if (first === 'pr' && second === 'create') return prCreate(rest);
  if (first === 'pr' && second === 'merge') return prMerge(rest);
  if (first === 'run' && second === 'view') return runView(rest);
  if (first === 'repo' && second === 'view') return repoView(rest);
  if (first === 'issue' && second === 'list') return issueList(rest);
  if (first === 'release') return release(second, rest);
  return finish(1, '', `unknown command "${[first, second].filter(Boolean).join(' ')}" for "gh"\n`);
}

void main();
