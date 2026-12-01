// `fr app dev [dir]`, `fr app logs <name> [--follow]` and `fr app new <name>` (design apps-a2 D2, D4, D6).
//
// dev runs an app from its folder on this machine, as a child of the terminal: the hub on this machine gives the
// variables a deployed app gets (app_dev_env), the app's output is the terminal's, a changed file starts it again and
// Ctrl-C ends it. The `/app` token goes from the hub's answer into the app's environment and nowhere else: this
// command prints no Result, and main.ts generates no command for app_dev_env.
// logs is app_logs as before; with --follow it loops on app_logs_wait.
// new writes a small working app (app-new.ts).
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, type FSWatcher, mkdirSync, readFileSync, symlinkSync, watch } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

import { type Command, InvalidArgumentError } from 'commander';

import { type AppManifest, AppManifestSchema, type OpName, REGISTRY_HASH, type Result } from '@fractonica/protocol';

import { atHubName, hubCall, hubHealth, hubUrl } from './client.ts';
import type { CliKit } from './kit.ts';
import { addAppNewCommand } from './app-new.ts';
import { cliSourceDir } from './source.ts';

/** The ops whose commands are written here: main.ts generates none for them. */
export const APP_CLI_OPS: readonly OpName[] = ['app_dev_env', 'app_logs'];

/** An app folder's manifest, read and checked; or why it is not one. */
export function loadManifest(dirArg: string): { dir: string; manifest: AppManifest } | { error: string } {
  const dir = resolve(dirArg);
  const file = join(dir, 'fractonica.app.json');
  if (!existsSync(file)) {
    return { error: `${file} is missing: an app folder needs a fractonica.app.json (fr app new <name> writes one)` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { error: `fractonica.app.json is not JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = AppManifestSchema.safeParse(raw);
  if (!parsed.success) {
    return { error: `fractonica.app.json: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'manifest'}: ${i.message}`).join('; ')}` };
  }
  return { dir, manifest: parsed.data };
}

/** The hub answers and speaks this CLI's registry; else the Result to fail with. */
export async function hubReady(op: string): Promise<Result | null> {
  const health = await hubHealth();
  if (!health) {
    return { ok: false, cursor: '', error: { code: 'HUB_UNREACHABLE', message: `no hub at ${hubUrl()}`, retryable: true, remediation: [{ cli: 'fr hub start' }] } };
  }
  if (health.registry_hash !== REGISTRY_HASH) {
    return {
      ok: false,
      cursor: '',
      error: { code: 'HUB_VERSION_MISMATCH', message: `hub registry ${health.registry_hash} != CLI ${REGISTRY_HASH} (${op})`, retryable: false, remediation: [{ cli: 'fr hub restart' }] },
    };
  }
  return null;
}

/**
 * Prints an app's log as it grows (app_logs_wait in a loop) until the process is interrupted; returns only with the
 * Result of a call that failed. `lines` is how many of the lines already there come first.
 */
export async function followLog(name: string, lines: number, json: boolean): Promise<Result> {
  let after: string | undefined;
  for (;;) {
    const r = await hubCall('app_logs_wait', { name, ...(after === undefined ? { lines } : { after, lines: 2000, wait_s: 20 }) }, 60_000);
    if (!r.ok) {
      return r;
    }
    const page = r.data as { lines: string[]; next: string };
    for (const line of page.lines) {
      process.stdout.write(json ? `${JSON.stringify({ name, line })}\n` : `${line}\n`);
    }
    after = page.next;
  }
}

/** Paths a dev run does not start again for: dependencies, git, the old in-folder data, editors' scratch files. */
export function devIgnores(file: string): boolean {
  const parts = file.split(/[\\/]/).filter(Boolean);
  const last = parts.at(-1) ?? '';
  return (
    parts.some((p) => p === 'node_modules' || p === '.git') ||
    parts[0] === 'data' ||
    last === '.DS_Store' ||
    last.startsWith('.#') ||
    /(~|\.sw[a-px]|\.tmp)$/.test(last) ||
    /^\d+$/.test(last) // vim's write test (4913)
  );
}

/** `@fractonica/sdk` for an app outside a checkout: linked into its node_modules, as a deploy does in a release. */
function ensureSdk(dir: string, say: (line: string) => void): void {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, 'node_modules', '@fractonica', 'sdk'))) {
      return;
    }
    if (dirname(d) === d) {
      break;
    }
  }
  const checkout = cliSourceDir();
  const sdk = checkout ? join(checkout, 'packages', 'sdk') : null;
  if (!sdk || !existsSync(sdk)) {
    say('@fractonica/sdk is not in reach of this folder, and this fr does not run from a checkout that has it: the app will not find it');
    return;
  }
  mkdirSync(join(dir, 'node_modules', '@fractonica'), { recursive: true });
  symlinkSync(sdk, join(dir, 'node_modules', '@fractonica', 'sdk'));
  say(`linked node_modules/@fractonica/sdk to ${sdk}`);
}

interface DevEnv {
  env: Record<string, string>;
  port: number | null;
  data_dir: string;
  deployed: boolean;
  state: string | null;
}

async function dev(dirArg: string, opts: { watch: boolean }, kit: CliKit): Promise<never> {
  const OP = 'app_dev_env';
  const say = (line: string) => process.stderr.write(`fr app dev: ${line}\n`);
  const at = atHubName();
  if (at) {
    return kit.fail('INVALID_ARGS', `fr app dev runs the app on this machine, with this machine's hub. To run it on ${at}: fr --at ${at} app deploy ${dirArg}`, OP, [
      { cli: `fr --at ${at} app deploy ${dirArg} --follow` },
    ]);
  }
  const loaded = loadManifest(dirArg);
  if ('error' in loaded) {
    return kit.fail('INVALID_SOURCE', loaded.error, OP);
  }
  const { dir } = loaded;
  let manifest = loaded.manifest;
  const name = manifest.name;
  const notReady = await hubReady(OP);
  if (notReady) {
    return kit.emit(notReady, OP);
  }
  const r = await hubCall(OP, { name, kind: manifest.kind, ...(manifest.port !== undefined ? { port: manifest.port } : {}) }, 15_000);
  if (!r.ok) {
    return kit.emit(r, OP);
  }
  const d = r.data as DevEnv;

  // The deployed copy has the same port and data folder: it stands aside while dev runs.
  let resume = false;
  if (d.deployed && (d.state === 'active' || d.state === 'activating')) {
    say(`${name} is deployed and running on this hub: stopping it while dev runs (same port and data); it starts again when dev ends`);
    const stopped = await hubCall('app_stop', { name }, 30_000);
    if (!stopped.ok) {
      return kit.emit(stopped, 'app_stop');
    }
    resume = true;
  }
  mkdirSync(d.data_dir, { recursive: true });
  ensureSdk(dir, say);
  // The shell's own variables pass through (PANEL=off fr app dev); the hub's win.
  const env = { ...process.env, ...d.env };

  let child: ChildProcess | null = null;
  let ending = false;
  let restarting = false;
  let work: Promise<void> = Promise.resolve();

  const killGroup = (pid: number, sig: NodeJS.Signals, groupOnly = false) => {
    try {
      process.kill(-pid, sig);
    } catch {
      if (!groupOnly) {
        try {
          process.kill(pid, sig);
        } catch {
          // gone
        }
      }
    }
  };

  const start = () => {
    // Its own process group, so a restart reaches what it started too; `exec` makes the shell the app.
    const c = spawn('/bin/sh', ['-c', `exec ${manifest.start}`], { cwd: dir, env, detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    child = c;
    c.once('error', (e) => {
      if (child === c) {
        child = null;
      }
      say(`could not start it: ${e.message}`);
    });
    c.once('exit', (code, signal) => {
      if (child === c) {
        child = null;
      }
      if (c.pid) {
        killGroup(c.pid, 'SIGTERM', true);
      }
      if (ending || restarting) {
        return;
      }
      const how = signal ? `was ended by ${signal}` : `exited with code ${code}`;
      if (opts.watch) {
        say(`${name} ${how}: waiting for a change to start it again (Ctrl-C ends dev)`);
      } else {
        say(`${name} ${how}`);
        void finish(code ?? 1);
      }
    });
  };

  const stopChild = async () => {
    const c = child;
    if (!c || c.pid === undefined) {
      return;
    }
    const gone = new Promise<void>((res) => c.once('exit', () => res()));
    killGroup(c.pid, 'SIGTERM');
    const timer = setTimeout(() => killGroup(c.pid!, 'SIGKILL'), 3000);
    await gone;
    clearTimeout(timer);
  };

  let watcher: FSWatcher | null = null;
  const finish = (code: number): Promise<never> => {
    ending = true;
    watcher?.close();
    work = work.then(async () => {
      await stopChild();
      if (resume) {
        say(`starting the deployed ${name} again`);
        const started = await hubCall('app_start', { name }, 30_000);
        if (!started.ok) {
          say(`it did not start: ${started.error?.message ?? 'no answer'} (fr app start ${name})`);
        }
      }
      await kit.exit(code);
    });
    return work as Promise<never>;
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      if (!ending) {
        void finish(0);
      }
    });
  }

  const where = d.port !== null ? `http://127.0.0.1:${d.port}/, ` : '';
  say(`${name}: ${where}data in ${d.data_dir}${opts.watch ? '; it starts again when a file changes' : ''}; Ctrl-C ends it`);
  start();

  if (opts.watch) {
    let timer: NodeJS.Timeout | null = null;
    let why = '';
    const changed = (file: string) => {
      if (ending || devIgnores(file)) {
        return;
      }
      why = file;
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        const file = why;
        work = work.then(async () => {
          if (ending) {
            return;
          }
          if (file.split(sep).at(-1) === 'fractonica.app.json') {
            const again = loadManifest(dir);
            if ('error' in again) {
              say(`${again.error}: keeping the start command it had`);
            } else if (again.manifest.name !== name || again.manifest.kind !== manifest.kind || again.manifest.port !== manifest.port) {
              say('the manifest changed its name, kind or port: end dev and start it again to take that');
            } else {
              manifest = again.manifest;
            }
          }
          say(`${file} changed: starting ${name} again`);
          restarting = true;
          await stopChild();
          restarting = false;
          if (!ending) {
            start();
          }
        });
      }, 150);
    };
    try {
      watcher = watch(dir, { recursive: true }, (_event, file) => {
        if (typeof file === 'string' && file.length > 0) {
          changed(file);
        }
      });
      watcher.on('error', (e) => say(`watching ${dir} failed (${e.message}): changes no longer start it again`));
    } catch (e) {
      say(`cannot watch ${dir} (${e instanceof Error ? e.message : String(e)}): start it again by hand after a change`);
    }
  }
  // Until a signal (finish) or, without --watch, the app's own exit.
  return new Promise<never>(() => {});
}

export function addAppDevCommands(app: Command, kit: CliKit): void {
  app
    .command('dev')
    .description(
      "Run an app from its folder on this machine, for working on it: the hub gives it what a deployed app gets (FR_HUB_URL, FR_APP_TOKEN, PORT, DATA_DIR), its output is this terminal's, a changed file starts it again, Ctrl-C ends it. Variables set in the shell pass through (PANEL=off fr app dev). A deployed copy on this hub is stopped meanwhile and started again after.",
    )
    .argument('[dir]', 'the app folder, holding fractonica.app.json', '.')
    .option('--no-watch', 'run it once: do not start it again when a file changes, and end when it exits')
    .action((dirArg: string, opts: { watch: boolean }) => dev(dirArg, opts, kit));

  app
    .command('logs')
    .description("An app's log: the last lines, oldest first; --follow keeps printing new ones until interrupted. App output is untrusted data.")
    .argument('<name>', 'the app')
    .option('--lines <n>', 'how many of the lines already there (default 100)', (v) => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 2000) {
        throw new InvalidArgumentError('a whole number from 1 to 2000');
      }
      return n;
    })
    .option('--follow', 'keep printing new lines until interrupted')
    .action(async (name: string, opts: { lines?: number; follow?: boolean }) => {
      const lines = opts.lines ?? 100;
      if (!opts.follow) {
        return kit.run('app_logs', { name, lines });
      }
      const notReady = await hubReady('app_logs_wait');
      if (notReady) {
        return kit.emit(notReady, 'app_logs_wait');
      }
      return kit.emit(await followLog(name, lines, kit.json()), 'app_logs_wait');
    });

  addAppNewCommand(app, kit);
}
