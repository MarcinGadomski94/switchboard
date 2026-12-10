/**
 * A preload for the many-agents bench (`tools/bench/many.ts`, `docs/performance.md` →
 * *Many agents at once*): `--import <this file>` in `NODE_OPTIONS` makes every Node process of
 * the run (the server, the fake CLIs, the MCP helpers) append one line per child process it
 * starts to `SWITCHBOARD_BENCH_SPAWN_LOG`: `<ms>\t<parent script>\t<command>\t<first argument>`.
 * Bench only; never loaded by the app.
 */
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const log = process.env['SWITCHBOARD_BENCH_SPAWN_LOG'];
if (log) {
  // Deep enough to reach the caller past the git helpers (the default keeps 10 frames).
  if (process.env['SWITCHBOARD_BENCH_SPAWN_STACKS'] === '1') Error.stackTraceLimit = 40;
  const parent = path.basename(process.argv[1] ?? 'node');
  const note = (command: unknown, args: unknown): void => {
    const first = Array.isArray(args) ? String(args[0] ?? '') : '';
    // `SWITCHBOARD_BENCH_SPAWN_STACKS=1`: where it came from (the awaited callers' names, `at async …` frames included).
    const where = process.env['SWITCHBOARD_BENCH_SPAWN_STACKS'] === '1'
      ? `\t${(new Error().stack ?? '').split('\n').slice(3, 40).map((frame) => /at (?:async )?([^\s(]+)/.exec(frame)?.[1] ?? '?').filter((name) => !/^(spawn|execFile|runCommand|new Promise|Promise)/.test(name)).join(' < ')}`
      : '';
    try {
      // Sync on purpose: a bench preload, one short line per spawn, never in the app.
      appendFileSync(log, `${Date.now()}\t${parent}\t${path.basename(String(command))}\t${first}${where}\n`);
    } catch {
      // The log is best effort.
    }
  };
  const { spawn, execFile } = childProcess;
  childProcess.spawn = ((command: string, ...rest: unknown[]) => {
    note(command, rest[0]);
    return (spawn as (...a: unknown[]) => unknown)(command, ...rest);
  }) as typeof spawn;
  childProcess.execFile = ((command: string, ...rest: unknown[]) => {
    note(command, rest[0]);
    return (execFile as (...a: unknown[]) => unknown)(command, ...rest);
  }) as typeof execFile;
  syncBuiltinESMExports();
}
