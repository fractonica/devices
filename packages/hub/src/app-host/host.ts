// The app host's files (design uno-q-services, UNOQ-2; apps-a2 D1): where apps live under FR_HOME, their settings
// files, the variables an app gets, releases and npm installs. The same on every hub; what starts and stops an app is
// its runner (runner.ts: systemd's units, or the hub's own child processes). Everything here runs as the hub's user
// (root on the UNO Q, whose unit starts the hub).
//
//   FR_HOME/apps/<name>/releases/<id>/   unpacked bundles (the current one and the one before)
//   FR_HOME/apps/<name>/current          symlink to the running release
//   FR_HOME/apps/<name>/data/            DATA_DIR: the app's own files, kept across deploys
//   FR_HOME/apps/<name>/settings.env     what app_env set (0600, values as given)
//   FR_HOME/apps/<name>/env              the variables it runs with: the hub's plus the settings (0600; a unit's
//                                        EnvironmentFile)
//   FR_HOME/apps/<name>/log/, run.json   the hub runner's: its log files, and the process it started (runner-hub.ts)
//   FR_HOME/apps/.uploads/<id>.tgz       bundles on their way in
//   FR_HOME/apps/apps.json               a summary (name, kind, port, description) for qonu-web and qonu-dash
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

import { APP_RESERVED_ENV, type AppKind } from '@fractonica/protocol';
import { paths } from '@fractonica/host';

export function appsRoot(): string {
  return join(paths.home(), 'apps');
}

export function appDir(name: string): string {
  return join(appsRoot(), name);
}

export function uploadPath(uploadId: string): string {
  return join(appsRoot(), '.uploads', `${uploadId}.tgz`);
}

/** What the hub keeps about an app (kv `app:<name>`): never a secret. */
export interface AppRecord {
  kind: AppKind;
  start: string;
  description: string | null;
  version: string | null;
  /** SHA-256 of the running bundle, 12 hex digits. */
  bundle: string;
  release: string;
  previous: string | null;
  port: number | null;
  env_required: string[];
  deployed_at: string;
  /** false after app_stop: not started with the board. */
  enabled: boolean;
}

export interface CmdResult {
  code: number;
  out: string;
}

/** A command's exit code and its stdout+stderr (never throws). */
export function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<CmdResult> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd, env: opts.env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

/** Like run, but each output line goes to `line` as it comes (npm installs, for the job's log). */
export function runStreaming(cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }, line: (text: string) => void): Promise<CmdResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'], signal: opts.signal });
    let out = '';
    let partial = '';
    const take = (chunk: Buffer) => {
      const text = partial + chunk.toString('utf8');
      const parts = text.split('\n');
      partial = parts.pop() ?? '';
      for (const p of parts) {
        line(p);
      }
      out = (out + chunk.toString('utf8')).slice(-64_000);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 127, out: `${out}${e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (partial) {
        line(partial);
      }
      resolve({ code: code ?? 1, out });
    });
  });
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

// ---------------------------------------------------------------- settings

/** KEY=VALUE lines (settings.env), as written by writeSettings. */
export function readSettings(name: string): Map<string, string> {
  const out = new Map<string, string>();
  const file = join(appDir(name), 'settings.env');
  if (!existsSync(file)) {
    return out;
  }
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      out.set(line.slice(0, eq), JSON.parse(line.slice(eq + 1)) as string);
    }
  }
  return out;
}

export function writeSettings(name: string, settings: Map<string, string>): void {
  const lines = [...settings].map(([k, v]) => `${k}=${JSON.stringify(v)}`);
  writePrivate(join(appDir(name), 'settings.env'), lines.length ? `${lines.join('\n')}\n` : '');
}

export function writePrivate(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/** A value as systemd's EnvironmentFile reads it: double quotes, with \ and " escaped. Newlines are refused earlier. */
function envQuote(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export interface HubVars {
  apiPort: number;
  appToken: string;
}

/**
 * The variables the hub gives an app (apps/README.md): the same for a deployed app on either runner and for a dev run
 * (`fr app dev`, with NODE_ENV=development).
 */
export function hubVarsFor(name: string, port: number | null, hub: HubVars, nodeEnv: 'production' | 'development' = 'production'): [string, string][] {
  const vars: [string, string][] = [
    ['FR_APP', name],
    ['FR_HUB_URL', `ws://127.0.0.1:${hub.apiPort}/app`],
    ['FR_APP_TOKEN', hub.appToken],
    ['DATA_DIR', join(appDir(name), 'data')],
    ['NODE_ENV', nodeEnv],
    // @fractonica/sdk is linked from the hub's checkout as TypeScript: Node strips the types under this condition.
    ['NODE_OPTIONS', '--conditions=@fractonica/source'],
  ];
  if (port !== null) {
    vars.push(['PORT', String(port)]);
  }
  return vars;
}

/** What a deployed app runs with: the hub's variables, then the app's settings (which may not override them). */
export function appVars(name: string, rec: AppRecord, hub: HubVars): [string, string][] {
  const vars = hubVarsFor(name, rec.port, hub);
  for (const [k, v] of readSettings(name)) {
    if (!(APP_RESERVED_ENV as readonly string[]).includes(k)) {
      vars.push([k, v]);
    }
  }
  return vars;
}

/** The app's variables as a file (0600): a unit's EnvironmentFile, and the record of what a hub-run app was started with. */
export function writeEnvFile(name: string, vars: readonly [string, string][]): void {
  writePrivate(join(appDir(name), 'env'), `${vars.map(([k, v]) => `${k}=${envQuote(v)}`).join('\n')}\n`);
}

/** PATH with this hub's own Node first, so an app's `node` and the deploy's `npm` are the ones the hub runs on. */
export function pathWithNode(env: NodeJS.ProcessEnv = process.env): string {
  const dir = dirname(process.execPath);
  const rest = (env.PATH ?? '/usr/local/bin:/usr/bin:/bin').split(':').filter((p) => p && p !== dir);
  return [dir, ...rest].join(':');
}

// ------------------------------------------------------------------ files

/** `current` -> releases/<id>, swapped atomically. */
export function pointCurrent(name: string, release: string): void {
  const dir = appDir(name);
  const tmp = join(dir, 'current.tmp');
  rmSync(tmp, { force: true });
  symlinkSync(join('releases', release), tmp);
  renameSync(tmp, join(dir, 'current'));
}

/** Releases other than these are deleted. */
export function pruneReleases(name: string, keep: (string | null)[]): void {
  const dir = join(appDir(name), 'releases');
  if (!existsSync(dir)) {
    return;
  }
  for (const r of readdirSync(dir)) {
    if (!keep.includes(r)) {
      rmSync(join(dir, r), { recursive: true, force: true });
    }
  }
}

/** Uploads older than an hour are dropped (an interrupted deploy). */
export function sweepUploads(): void {
  const dir = join(appsRoot(), '.uploads');
  if (!existsSync(dir)) {
    return;
  }
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (Date.now() - statSync(p).mtimeMs > 3600_000) {
      unlinkSync(p);
    }
  }
}

/** The LAN address apps answer on: wlan0's IPv4 (a board), else en0's (a Mac), else the first external IPv4. */
export function lanAddress(): string | null {
  const ifs = networkInterfaces();
  const v4 = (list: ReturnType<typeof networkInterfaces>[string]) => list?.find((a) => a.family === 'IPv4' && !a.internal)?.address;
  return v4(ifs.wlan0) ?? v4(ifs.en0) ?? Object.values(ifs).map(v4).find((a) => a !== undefined) ?? null;
}

/** apps.json for qonu-web's landing page and qonu-dash: what is published where (no secrets). */
export function writeSummary(apps: { name: string; kind: AppKind; port: number | null; description: string | null }[]): void {
  mkdirSync(appsRoot(), { recursive: true });
  const tmp = join(appsRoot(), 'apps.json.tmp');
  writeFileSync(tmp, `${JSON.stringify({ apps }, null, 1)}\n`);
  renameSync(tmp, join(appsRoot(), 'apps.json'));
}
