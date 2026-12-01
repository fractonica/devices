// The hub runner (design apps-a2 D1): on a machine without systemd (a Mac) the hub runs each enabled app itself, as a
// child process in the app's `current` folder, and does for it what a unit does: starts it again 3 s after it exits,
// keeps its output as its log, stops it on request. Its apps live while the hub lives: they are stopped when the hub
// stops (stopAll) and started when it starts (restoreApps). Unlike a unit, an app here has no sandbox: it runs with
// the rights of the hub's user.
//
//   FR_HOME/apps/<name>/log/app.log      its output, a time before each line; app.log.1 … .3 are the files before
//   FR_HOME/apps/<name>/run.json         the process started for it (pid and when), for a hub that finds it left over
//
// A hub that dies without stopping its apps leaves them running. The next one finds each by run.json, checks that the
// pid is still the process it was (its start time) and stops it before starting the app again, so a port is never
// asked for twice.
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { rotateLog } from '@fractonica/host';

import { type AppRecord, appDir, pathWithNode, run } from './host.ts';
import type { AppRunner, LogPage, RunState } from './runner.ts';

/** As a unit's RestartSec, and how long a stop waits before SIGKILL (tests shorten both). */
const restartMs = () => Number(process.env.FR_APP_RESTART_MS ?? 3000);
const stopMs = () => Number(process.env.FR_APP_STOP_MS ?? 5000);

const LOG_MAX_BYTES = 1 << 20;
const LOG_KEEP = 3;
/** Lines of this hub run kept in memory for app_logs_wait. */
const RING_LINES = 2000;
/** One line of an app's output is cut at this length. */
const LINE_MAX = 8192;

/** This hub process, in a log cursor: a cursor of another run starts again from the latest lines. */
const RUN = `${Date.now().toString(36)}${process.pid.toString(36)}`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists and is someone else's.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Signals the process group the app leads (it was started detached), else the process. `groupOnly` after the app
 * itself has exited: its pid may be another program's by then, its group is still only what it started.
 */
function signalGroup(pid: number, sig: NodeJS.Signals, groupOnly = false): void {
  try {
    process.kill(-pid, sig);
  } catch {
    if (groupOnly) {
      return;
    }
    try {
      process.kill(pid, sig);
    } catch {
      // gone
    }
  }
}

/** When a pid was started, as `ps` words it (the same words for the same process); null when ps cannot say. */
async function startedAt(pid: number): Promise<string | null> {
  const r = await run('ps', ['-o', 'lstart=', '-p', String(pid)], { timeoutMs: 5000 });
  const text = r.out.trim();
  return r.code === 0 && text.length > 0 && !text.includes('\n') ? text : null;
}

async function rssBytes(pid: number): Promise<number | null> {
  const r = await run('ps', ['-o', 'rss=', '-p', String(pid)], { timeoutMs: 5000 });
  const kb = Number(r.out.trim());
  return r.code === 0 && Number.isFinite(kb) && kb > 0 ? kb * 1024 : null;
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() >= until) {
      return false;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

/** What an app is started with besides its own variables: enough of the hub's environment to find node and a home. */
function baseEnv(): Record<string, string> {
  const out: Record<string, string> = { PATH: pathWithNode() };
  for (const k of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR']) {
    const v = process.env[k];
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/** An app's log: a file with a time before each line, and this run's lines in memory with a waiting list. */
export class AppLog {
  readonly #dir: string;
  readonly #ring: { seq: number; text: string }[] = [];
  #seq = 0;
  #bytes = -1;
  readonly #waiters = new Set<() => void>();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get file(): string {
    return join(this.#dir, 'app.log');
  }

  /** One line, as it will read in the log. */
  write(text: string): void {
    const line = `${new Date().toISOString()} ${text.length > LINE_MAX ? `${text.slice(0, LINE_MAX)}…` : text}`;
    try {
      if (this.#bytes < 0) {
        mkdirSync(this.#dir, { recursive: true });
        this.#bytes = existsSync(this.file) ? statSync(this.file).size : 0;
      }
      if (this.#bytes > LOG_MAX_BYTES) {
        rotateLog(this.file, { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP, how: 'rename' });
        this.#bytes = 0;
      }
      appendFileSync(this.file, `${line}\n`);
      this.#bytes += Buffer.byteLength(line) + 1;
    } catch {
      // A full disk or a removed folder costs the file, not the app or the hub: the line stays in memory.
      this.#bytes = -1;
    }
    this.#ring.push({ seq: ++this.#seq, text: line });
    if (this.#ring.length > RING_LINES) {
      this.#ring.shift();
    }
    for (const w of [...this.#waiters]) {
      w();
    }
  }

  /** The last `lines` lines on disk (this run's and the runs' before it), oldest first. */
  tail(lines: number): string[] {
    const out: string[] = [];
    for (const f of [this.file, `${this.file}.1`]) {
      if (out.length >= lines) {
        break;
      }
      try {
        const text = readFileSync(f, 'utf8');
        out.unshift(...text.split('\n').filter((l) => l.length > 0));
      } catch {
        // no such file yet
      }
    }
    return out.slice(-lines);
  }

  cursor(): string {
    return `h${RUN}.${this.#seq}`;
  }

  /** This run's line number in a cursor; null for none, another run's, or one older than what memory holds. */
  #seqOf(after: string | undefined): number | null {
    const m = after === undefined ? null : /^h([0-9a-z]+)\.(\d+)$/.exec(after);
    if (!m || m[1] !== RUN) {
      return null;
    }
    const seq = Number(m[2]);
    const oldest = this.#ring[0]?.seq ?? this.#seq + 1;
    return seq <= this.#seq && seq >= oldest - 1 ? seq : null;
  }

  async after(after: string | undefined, lines: number, waitMs: number, signal?: AbortSignal): Promise<LogPage> {
    const seq = this.#seqOf(after);
    if (seq === null) {
      return { lines: this.tail(lines), next: this.cursor() };
    }
    if (seq === this.#seq && waitMs > 0 && !signal?.aborted) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          this.#waiters.delete(done);
          signal?.removeEventListener('abort', done);
          resolve();
        };
        const t = setTimeout(done, waitMs);
        this.#waiters.add(done);
        signal?.addEventListener('abort', done, { once: true });
      });
    }
    const fresh = this.#ring.filter((l) => l.seq > seq).slice(-lines);
    return { lines: fresh.map((l) => l.text), next: this.cursor() };
  }
}

interface Entry {
  name: string;
  rec: AppRecord;
  vars: readonly [string, string][];
  /** It should be running: an exit is followed by a start. */
  wanted: boolean;
  child: ChildProcess | null;
  pid: number | null;
  /** Resolves when the current child has exited. */
  exited: Promise<void>;
  /** The start that follows an exit, while it waits. */
  timer: NodeJS.Timeout | null;
  restarts: number;
  /** A start that could not be made at all (no shell, no folder). */
  failed: string | null;
  log: AppLog;
  /** One apply, stop or remove at a time. */
  busy: Promise<void>;
}

export class HubRunner implements AppRunner {
  readonly kind = 'hub' as const;
  readonly #apps = new Map<string, Entry>();
  readonly #logs = new Map<string, AppLog>();

  unit(): null {
    return null;
  }

  #log(name: string): AppLog {
    let log = this.#logs.get(name);
    if (!log) {
      log = new AppLog(join(appDir(name), 'log'));
      this.#logs.set(name, log);
    }
    return log;
  }

  #entry(name: string, rec: AppRecord, vars: readonly [string, string][]): Entry {
    let e = this.#apps.get(name);
    if (!e) {
      e = { name, rec, vars, wanted: false, child: null, pid: null, exited: Promise.resolve(), timer: null, restarts: 0, failed: null, log: this.#log(name), busy: Promise.resolve() };
      this.#apps.set(name, e);
    }
    return e;
  }

  /** Runs `fn` after whatever this app is doing; a failure is the caller's, never the next one's. */
  #serial(e: Entry, fn: () => Promise<void>): Promise<void> {
    const next = e.busy.then(fn);
    e.busy = next.catch(() => undefined);
    return next;
  }

  #runFile(name: string): string {
    return join(appDir(name), 'run.json');
  }

  /** A process a hub before this one started for the app and did not stop: stopped, when it is still that process. */
  async #reap(e: Entry): Promise<void> {
    const file = this.#runFile(e.name);
    let left: { pid?: unknown; started?: unknown } | null = null;
    try {
      left = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; started?: unknown };
    } catch {
      return;
    }
    rmSync(file, { force: true });
    const pid = typeof left?.pid === 'number' && Number.isInteger(left.pid) && left.pid > 1 ? left.pid : null;
    if (pid === null || typeof left?.started !== 'string' || !alive(pid)) {
      return;
    }
    // The pid may be another program's by now: only the same start time makes it ours.
    if ((await startedAt(pid)) !== left.started) {
      return;
    }
    e.log.write(`hub: found it still running from a hub before this one (pid ${pid}): stopping that one first`);
    signalGroup(pid, 'SIGTERM');
    if (!(await waitGone(pid, stopMs()))) {
      signalGroup(pid, 'SIGKILL');
      await waitGone(pid, 2000);
    }
  }

  async #start(e: Entry): Promise<void> {
    await this.#reap(e);
    e.failed = null;
    const cwd = join(appDir(e.name), 'current');
    let child: ChildProcess;
    try {
      // Its own process group (detached), so a stop reaches what it started too; `exec` makes the shell the app.
      child = spawn('/bin/sh', ['-c', `exec ${e.rec.start}`], { cwd, env: { ...baseEnv(), ...Object.fromEntries(e.vars) }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      e.failed = err instanceof Error ? err.message : String(err);
      e.log.write(`hub: could not start it: ${e.failed}`);
      return;
    }
    const pid = child.pid ?? null;
    e.child = child;
    e.pid = pid;
    let partial = { out: '', err: '' };
    const take = (which: 'out' | 'err') => (chunk: Buffer) => {
      const parts = (partial[which] + chunk.toString('utf8')).split('\n');
      partial[which] = parts.pop() ?? '';
      for (const p of parts) {
        e.log.write(p);
      }
    };
    child.stdout?.on('data', take('out'));
    child.stderr?.on('data', take('err'));
    let over = false;
    e.exited = new Promise<void>((resolve) => {
      const end = (how: string, spawnError: boolean) => {
        if (over) {
          return;
        }
        over = true;
        if (e.child === child) {
          e.child = null;
          e.pid = null;
        }
        rmSync(this.#runFile(e.name), { force: true });
        if (pid !== null && !spawnError) {
          // As a unit's cgroup: what the app started and left behind goes with it.
          signalGroup(pid, 'SIGTERM', true);
        }
        if (spawnError) {
          e.failed = how;
        }
        if (e.wanted && this.#apps.get(e.name) === e) {
          e.restarts++;
          e.log.write(`hub: ${how}; starting it again in ${restartMs() / 1000} s`);
          e.timer = setTimeout(() => {
            e.timer = null;
            void this.#serial(e, async () => {
              if (e.wanted && !e.child) {
                await this.#start(e);
              }
            });
          }, restartMs());
        } else {
          e.log.write(`hub: ${how}`);
        }
        resolve();
      };
      // The last line may have no newline; the pipes close after the exit, once what the app wrote is read.
      child.once('close', () => {
        for (const which of ['out', 'err'] as const) {
          if (partial[which]) {
            e.log.write(partial[which]);
          }
        }
        partial = { out: '', err: '' };
      });
      child.once('error', (err) => end(`could not start it: ${err.message}`, true));
      child.once('exit', (code, signal) => end(signal ? `it was ended by ${signal}` : `it exited with code ${code}`, false));
    });
    if (pid !== null) {
      e.log.write(`hub: started (pid ${pid})`);
      const started = await startedAt(pid);
      if (started !== null && e.child === child) {
        try {
          writeFileSync(this.#runFile(e.name), `${JSON.stringify({ pid, started, release: e.rec.release })}\n`);
        } catch {
          // Without it a leftover is not found; the app runs all the same.
        }
      }
    }
  }

  async #stop(e: Entry, graceMs = stopMs()): Promise<void> {
    e.wanted = false;
    if (e.timer) {
      clearTimeout(e.timer);
      e.timer = null;
    }
    const child = e.child;
    const pid = e.pid;
    if (!child || pid === null) {
      return;
    }
    signalGroup(pid, 'SIGTERM');
    const gone = await Promise.race([e.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))]);
    if (!gone) {
      e.log.write(`hub: still running ${graceMs / 1000} s after SIGTERM: SIGKILL`);
      signalGroup(pid, 'SIGKILL');
      await Promise.race([e.exited, new Promise((r) => setTimeout(r, 2000))]);
    }
  }

  apply(name: string, rec: AppRecord, vars: readonly [string, string][], restart: boolean): Promise<void> {
    const e = this.#entry(name, rec, vars);
    return this.#serial(e, async () => {
      e.rec = rec;
      e.vars = vars;
      if (!rec.enabled) {
        await this.#stop(e);
        return;
      }
      const running = e.child !== null;
      if (running && !restart) {
        e.wanted = true;
        return;
      }
      await this.#stop(e);
      e.wanted = true;
      e.restarts = 0;
      await this.#start(e);
    });
  }

  async state(name: string): Promise<RunState> {
    const e = this.#apps.get(name);
    if (e?.child && e.pid !== null) {
      return { state: 'active', sub_state: 'running', pid: e.pid, memory_bytes: await rssBytes(e.pid), restarts: e.restarts };
    }
    if (e?.timer) {
      return { state: 'activating', sub_state: 'auto-restart', pid: null, memory_bytes: null, restarts: e.restarts };
    }
    if (e?.failed && e.wanted) {
      return { state: 'failed', sub_state: 'failed', pid: null, memory_bytes: null, restarts: e.restarts };
    }
    const there = existsSync(join(appDir(name), 'current'));
    return { state: there ? 'inactive' : 'missing', sub_state: there ? 'dead' : '', pid: null, memory_bytes: null, restarts: e ? e.restarts : null };
  }

  async logs(name: string, lines: number): Promise<string[]> {
    return this.#log(name).tail(lines);
  }

  logsAfter(name: string, after: string | undefined, lines: number, waitMs: number, signal?: AbortSignal): Promise<LogPage> {
    return this.#log(name).after(after, lines, waitMs, signal);
  }

  async remove(name: string): Promise<void> {
    const e = this.#apps.get(name);
    if (e) {
      await this.#serial(e, () => this.#stop(e));
      this.#apps.delete(name);
    }
    this.#logs.delete(name);
    rmSync(this.#runFile(name), { force: true });
  }

  async stopAll(graceMs?: number): Promise<void> {
    await Promise.all([...this.#apps.values()].map((e) => this.#serial(e, () => this.#stop(e, graceMs))));
    this.#apps.clear();
    this.#logs.clear();
  }
}
