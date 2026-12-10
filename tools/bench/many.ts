/**
 * `node tools/bench/many.ts [--agents 12] [--measure-s 60] [--warmup-s 10] [--load steps|turns] [--every-s 1] [--out <dir>] [--browser] [--browser-s 30] [--stacks] [--no-build]`:
 * many agents at once (`docs/performance.md` → *Many agents at once*). One test server on a test
 * port (`SWITCHBOARD_TEST_PORTS`) with a throwaway data folder, fake CLIs only: `--agents` live
 * fake-claude sessions, each with the real `switchboard` MCP helper (`FAKE_CLAUDE_MCP_RUN=1`), all
 * working in one git repo. `--load steps` (default): each agent works through one long turn with a
 * Write every `--every-s` seconds (`[fake:steps]`). `--load turns`: each gets a message every
 * `--every-s` seconds that writes a file and fires 4 short turns of its own (`[fake:fire]`): a
 * turn-heavy load (every turn's start and end runs git: checkpoints, touched files, the Diff count).
 *
 * Measured over `--measure-s` after `--warmup-s`:
 * - CPU seconds of the server and of every process under it (fake CLIs, helpers), from the OS;
 * - the server's CPU profile (inspector; `server.cpuprofile` in `--out`, summarized here);
 * - child processes started per minute, by parent and command (a `--import` preload,
 *   `tools/bench/spawn-log.ts`, in every Node process of the run); `--stacks` adds the callers' names
 *   to each kind (where the git runs come from);
 * - events stored and the bytes `/hub?delta=1` sent.
 *
 * `--browser`: then the v2 page in headless Chromium (Playwright) for `--browser-s` on Home, the
 * Agents list and one agent's chat while the agents keep working: main-thread busy share and a CPU
 * profile per page (`browser-<page>.cpuprofile`).
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { chromium } from '@playwright/test';
import globalSetup from '../../tests/e2e/global-setup.ts';
import { freeTestPorts, removeTempDir } from '../../tests/helpers/net.ts';
import { startServer } from '../../tests/helpers/server-process.ts';
import { openStore, storeFile } from '../../src/server/db/store.ts';
import { summarize } from './profile.ts';
import { clientFor, makeBenchWorld, startLiveSession, type BenchClient } from './server.ts';
import { Inspector } from './soak.ts';
import { PLAN_ID, samplePlan } from '../../tests/e2e/project-graph-sample.ts';

const run = promisify(execFile);

/** One process of the OS's table. */
interface ProcRow {
  readonly pid: number;
  readonly ppid: number;
  readonly cpuS: number;
  readonly command: string;
}

/** Every process with its parent and CPU seconds so far (Windows: CIM; elsewhere: `ps`). */
async function processTable(): Promise<ProcRow[]> {
  if (process.platform === 'win32') {
    const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime,CommandLine | ConvertTo-Json -Compress';
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { maxBuffer: 64 * 1024 * 1024 });
    const rows = JSON.parse(stdout) as Array<{ ProcessId: number; ParentProcessId: number; KernelModeTime: number | null; UserModeTime: number | null; CommandLine: string | null }>;
    return rows.map((r) => ({ pid: r.ProcessId, ppid: r.ParentProcessId, cpuS: ((r.KernelModeTime ?? 0) + (r.UserModeTime ?? 0)) / 1e7, command: r.CommandLine ?? '' }));
  }
  const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,time=,command='], { maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => {
      const text = m[3] ?? '0';
      const [days, rest] = text.includes('-') ? text.split('-') : ['0', text];
      let seconds = 0;
      for (const part of (rest ?? '').split(':').map(Number)) seconds = seconds * 60 + part;
      return { pid: Number(m[1]), ppid: Number(m[2]), cpuS: Number(days) * 86_400 + seconds, command: m[4] ?? '' };
    });
}

/** Busy seconds of all cores so far. */
function machineBusyS(): number {
  return os.cpus().reduce((sum, cpu) => sum + cpu.times.user + cpu.times.sys + cpu.times.irq + cpu.times.nice, 0) / 1000;
}

/** What a process under the server is. */
function kindOf(command: string): string {
  if (/sb-mcp\.(ts|js|mjs)/.test(command)) return 'mcp helper';
  if (/sb-access-mcp/.test(command)) return 'access helper';
  if (/fake-claude/.test(command)) return 'agent CLI (fake)';
  if (/\bgit(\.exe)?\b/.test(command)) return 'git';
  return command.slice(0, 60);
}

/** The server's pid and everything under it, with CPU seconds. */
function tree(rows: readonly ProcRow[], root: number): Map<number, ProcRow> {
  const out = new Map<number, ProcRow>();
  const byParent = new Map<number, ProcRow[]>();
  for (const row of rows) byParent.set(row.ppid, [...(byParent.get(row.ppid) ?? []), row]);
  const walk = (pid: number): void => {
    for (const child of byParent.get(pid) ?? []) {
      if (out.has(child.pid)) continue;
      out.set(child.pid, child);
      walk(child.pid);
    }
  };
  const self = rows.find((row) => row.pid === root);
  if (self) out.set(root, self);
  walk(root);
  return out;
}

async function eventTotal(dataDir: string): Promise<number> {
  const store = await openStore(storeFile(dataDir));
  try {
    return Number(store.db.prepare('SELECT COUNT(*) AS n FROM events').get()?.['n'] ?? 0);
  } finally {
    await store.close();
  }
}

/**
 * Keeps one agent busy until `stop`: `steps`: one long turn with a Write every `everyMs`; `turns`: a
 * message every `everyMs` that writes a file and fires 4 short turns of its own.
 */
async function drive(client: BenchClient, id: string, index: number, load: string, everyMs: number, stop: AbortSignal, stats: { posted: number; refused: number }): Promise<void> {
  let n = 0;
  // Staggered, as agents are.
  await new Promise((resolve) => setTimeout(resolve, (index * everyMs) / 12));
  if (load === 'steps') {
    const answer = await client.post(`/api/sessions/${id}/messages`, { text: `[fake:write work/agent-${index}/notes.txt] [fake:steps 500 ${everyMs}] work through it` }).catch(() => ({ status: 0 }));
    if (answer.status >= 200 && answer.status < 300) stats.posted += 1;
    else stats.refused += 1;
    return;
  }
  while (!stop.aborted) {
    n += 1;
    const text = `[fake:write work/agent-${index}/file-${n % 5}.txt] [fake:fire 4 400] step ${n}`;
    const answer = await client.post(`/api/sessions/${id}/messages`, { text }).catch(() => ({ status: 0 }));
    if (answer.status >= 200 && answer.status < 300) stats.posted += 1;
    else stats.refused += 1;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

function round(value: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      agents: { type: 'string', default: '12' },
      'measure-s': { type: 'string', default: '60' },
      'warmup-s': { type: 'string', default: '10' },
      'every-s': { type: 'string', default: '1' },
      load: { type: 'string', default: 'steps' },
      out: { type: 'string', default: '.bench/many' },
      browser: { type: 'boolean', default: false },
      'browser-s': { type: 'string', default: '30' },
      'no-build': { type: 'boolean', default: false },
      stacks: { type: 'boolean', default: false },
    },
  });
  const agents = Number(values.agents);
  const measureMs = Number(values['measure-s']) * 1000;
  const out = path.resolve(values.out);
  await mkdir(out, { recursive: true });
  if (values.browser && !values['no-build']) await globalSetup();
  const report: Record<string, unknown> = { agents, load: values.load, everyS: Number(values['every-s']), measureS: measureMs / 1000, platform: process.platform };
  const world = await makeBenchWorld('bench-many', { bigEvents: 300, mediumSessions: 2, mediumEvents: 300, usageReadings: 200, checkpoints: 20 });
  const spawnLog = path.join(world.tmp, 'spawns.log');
  await writeFile(spawnLog, '');
  const preload = pathToFileURL(path.join(import.meta.dirname, 'spawn-log.ts')).href;
  const inspectPort = (await freeTestPorts()).at(-1) ?? 0;
  const server = await startServer(
    {
      ...world.env,
      FAKE_CLAUDE_MCP_RUN: '1',
      SWITCHBOARD_BENCH_SPAWN_LOG: spawnLog,
      ...(values.stacks ? { SWITCHBOARD_BENCH_SPAWN_STACKS: '1' } : {}),
      NODE_OPTIONS: `--import ${preload}`,
      SWITCHBOARD_UI_THEME_DEFAULT: 'v2',
    },
    60_000,
    [`--inspect=127.0.0.1:${inspectPort}`],
  );
  const pid = server.child.pid ?? 0;
  const stop = new AbortController();
  try {
    const client = await clientFor(world, server);
    // The machine before any agent runs (the same wall time is subtracted below: other programs, the test server idling).
    const idleBusy0 = machineBusyS();
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const idlePerS = (machineBusyS() - idleBusy0) / 10;
    const ids = await Promise.all(Array.from({ length: agents }, (_, i) => startLiveSession(client, `agent-${i + 1}`)));
    console.log(`${ids.length} agents up`);
    const stats = { posted: 0, refused: 0 };
    const everyMs = Number(values['every-s']) * 1000;
    const drivers = ids.map((id, i) => drive(client, id, i, values.load, everyMs, stop.signal, stats));
    await new Promise((resolve) => setTimeout(resolve, Number(values['warmup-s']) * 1000));

    // Server phase.
    const inspector = await Inspector.connect(inspectPort);
    await inspector.send('Profiler.enable');
    await inspector.send('Profiler.setSamplingInterval', { interval: 500 });
    // Turns that started and ended in the window (the whole-list stream carries each session's status).
    const status = new Map<string, string>();
    const turns = { started: 0, ended: 0 };
    const statusHub = client.hub('/hub', (name, data) => {
      if (name !== 'sessionUpdated') return;
      const session = JSON.parse(data) as { id: string; status: string };
      const before = status.get(session.id);
      if (before !== undefined && before !== 'run' && session.status === 'run') turns.started += 1;
      if (before === 'run' && session.status !== 'run') turns.ended += 1;
      status.set(session.id, session.status);
    });
    const hub = client.hub('/hub?delta=1');
    const events0 = await eventTotal(world.dataDir);
    const spawns0 = (await readFile(spawnLog, 'utf8')).split('\n').filter(Boolean).length;
    const table0 = tree(await processTable(), pid);
    const busy0 = machineBusyS();
    const posted0 = stats.posted;
    const t0 = Date.now();
    await inspector.send('Profiler.start');
    await new Promise((resolve) => setTimeout(resolve, measureMs));
    const { profile } = await inspector.send<{ profile: unknown }>('Profiler.stop');
    const busy1 = machineBusyS();
    const table1 = tree(await processTable(), pid);
    const wallS = (Date.now() - t0) / 1000;
    const events1 = await eventTotal(world.dataDir);
    const spawnLines = (await readFile(spawnLog, 'utf8')).split('\n').filter(Boolean).slice(spawns0);
    hub.close();
    statusHub.close();
    await writeFile(path.join(out, 'server.cpuprofile'), JSON.stringify(profile));

    // CPU by kind (processes alive at both ends; short-lived ones are counted as spawns below).
    const byKind = new Map<string, { count: number; cpuS: number }>();
    for (const [p, row] of table1) {
      const before = table0.get(p);
      const kind = p === pid ? 'server' : kindOf(row.command);
      const entry = byKind.get(kind) ?? { count: 0, cpuS: 0 };
      entry.count += 1;
      entry.cpuS += row.cpuS - (before?.cpuS ?? 0);
      byKind.set(kind, entry);
    }
    const cpu = Object.fromEntries([...byKind].map(([kind, e]) => [kind, { processes: e.count, cpuS: round(e.cpuS, 2), pctOfCore: round((e.cpuS / wallS) * 100) }]));
    const spawnsByKind = new Map<string, number>();
    for (const line of spawnLines) {
      const [, parent, command, first, where] = line.split('\t');
      const key = `${parent} → ${command}${command === 'git' || command === 'git.exe' ? ` ${first}` : ''}${where ? ` :: ${where.replaceAll(`${pathToFileURL(process.cwd()).href}/`, '')}` : ''}`;
      spawnsByKind.set(key, (spawnsByKind.get(key) ?? 0) + 1);
    }
    const perMin = (n: number): number => round((n / wallS) * 60);
    report['server'] = {
      wallS: round(wallS),
      messagesPosted: stats.posted - posted0,
      events: events1 - events0,
      eventsPerS: round((events1 - events0) / wallS),
      cpu,
      // Every core's busy time above the idle baseline, short-lived children included: % of one core.
      machinePctOfCore: round(((busy1 - busy0) / wallS - idlePerS) * 100),
      machineIdlePctOfCore: round(idlePerS * 100),
      spawnsPerMin: perMin(spawnLines.length),
      spawnsByKindPerMin: Object.fromEntries([...spawnsByKind].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, perMin(n)])),
      hubDeltaKbPerS: round(hub.stats.bytes / 1024 / wallS),
      hubEvents: Object.fromEntries([...hub.stats.events].map(([k, v]) => [k, v.count])),
      turns,
    };
    const summary = summarize(profile as Parameters<typeof summarize>[0]);
    report['serverProfileTop'] = [...summary.functions].sort((a, b) => b.self - a.self).slice(0, 30).map((f) => `${f.self.toFixed(0).padStart(6)} ms self  ${f.total.toFixed(0).padStart(6)} ms total  ${f.name}`);
    console.log(JSON.stringify(report['server'], null, 2));
    for (const line of report['serverProfileTop'] as string[]) console.log(line);

    // Browser phase.
    if (values.browser) {
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        const pages: Record<string, unknown> = {};
        const metric = async (): Promise<Record<string, number>> => {
          const { metrics } = (await cdp.send('Performance.getMetrics')) as { metrics: Array<{ name: string; value: number }> };
          return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
        };
        // The project graph: the e2e sample plan (15 steps, some running), served in place of the Plans API.
        const plan = samplePlan();
        await page.route(new RegExp(`/api/plans/${PLAN_ID}(\\?.*)?$`), (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, json: plan }) : route.fallback()));
        await page.route(new RegExp(`/api/plans/${PLAN_ID}/`), (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, json: [] }) : route.fallback()));
        for (const [label, route] of [['home', '/'], ['agents', '/agents'], ['agent', `/agents/${ids[0]}`], ['graph', `/projects/${PLAN_ID}/graph`]] as const) {
          await page.goto(`${server.baseUrl}${route}`);
          await new Promise((resolve) => setTimeout(resolve, 3_000));
          const m0 = await metric();
          const b0 = Date.now();
          await cdp.send('Profiler.start');
          await new Promise((resolve) => setTimeout(resolve, Number(values['browser-s']) * 1000));
          const { profile: browserProfile } = (await cdp.send('Profiler.stop')) as { profile: unknown };
          const m1 = await metric();
          const s = (Date.now() - b0) / 1000;
          await writeFile(path.join(out, `browser-${label}.cpuprofile`), JSON.stringify(browserProfile));
          const top = [...summarize(browserProfile as Parameters<typeof summarize>[0]).functions].sort((a, b) => b.self - a.self).slice(0, 20).map((f) => `${f.self.toFixed(0).padStart(6)} ms self  ${f.total.toFixed(0).padStart(6)} ms total  ${f.name}`);
          pages[label] = {
            busyPct: round((((m1['TaskDuration'] ?? 0) - (m0['TaskDuration'] ?? 0)) / s) * 100),
            scriptPct: round((((m1['ScriptDuration'] ?? 0) - (m0['ScriptDuration'] ?? 0)) / s) * 100),
            layoutPct: round((((m1['LayoutDuration'] ?? 0) - (m0['LayoutDuration'] ?? 0)) / s) * 100),
            styleRecalcPct: round((((m1['RecalcStyleDuration'] ?? 0) - (m0['RecalcStyleDuration'] ?? 0)) / s) * 100),
            layoutsPerS: round(((m1['LayoutCount'] ?? 0) - (m0['LayoutCount'] ?? 0)) / s),
            nodes: m1['Nodes'],
            top,
          };
          console.log(label, JSON.stringify(pages[label], null, 2));
        }
        report['browser'] = pages;
      } finally {
        await browser.close();
      }
    }
    stop.abort();
    await Promise.allSettled(drivers);
    report['drive'] = stats;
  } finally {
    stop.abort();
    await writeFile(path.join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    await server.stop();
    await removeTempDir(world.tmp).catch(() => undefined);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
