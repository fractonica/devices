// Apps on a hub without systemd (design apps-a2 D1): the app_* ops with the hub runner (FR_APP_RUNNER=hub), which
// starts each app as a real child process. FR_HOME is a temp dir; the apps are a few lines of Node each.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APP_CHUNK_MAX_BYTES, findOp } from '../../protocol/src/index.ts';
import { restoreApps } from '../src/app-host/ops.ts';
import { HubRunner } from '../src/app-host/runner-hub.ts';
import { stopApps } from '../src/app-host/runner.ts';
import type { HubContext } from '../src/context.ts';
import { openDb } from '../src/db.ts';
import { JobRunner } from '../src/jobs.ts';
import { HANDLERS } from '../src/ops.ts';

const RUNNER_HUB = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app-host', 'runner-hub.ts');
const ENV = ['FR_HOME', 'FR_APP_RUNNER', 'FR_APP_FAKE_SYSTEMD', 'FR_APP_CHECK_MS', 'FR_APP_RESTART_MS', 'FR_APP_STOP_MS'];

let work = '';
const saved: Record<string, string | undefined> = {};
let hub: HubContext;

interface View {
  name: string;
  runner: string;
  unit: string | null;
  state: string;
  sub_state: string;
  pid: number | null;
  memory_bytes: number | null;
  restarts: number | null;
  port: number | null;
  env: string[];
}

async function call<T>(name: string, input: Record<string, unknown>): Promise<T> {
  const op = findOp(name)!;
  return (await (HANDLERS as Record<string, (i: unknown, h: HubContext) => unknown>)[name]!(op.input.parse(input), hub)) as T;
}

async function deploy(name: string, dir: string): Promise<{ status: string; result?: View; error?: { code: string; message: string } }> {
  const b = execFileSync('tar', ['-czf', '-', '-C', dir, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const id = `up${createHash('sha256').update(b).digest('hex').slice(0, 14)}`;
  for (let off = 0; off < b.length; off += APP_CHUNK_MAX_BYTES) {
    await call('app_upload', { name, upload_id: id, offset: off, total_bytes: b.length, data_b64: b.subarray(off, off + APP_CHUNK_MAX_BYTES).toString('base64') });
  }
  return call('app_deploy', { name, upload_id: id, sha256: createHash('sha256').update(b).digest('hex'), wait_s: 30 });
}

/** An app folder: its manifest and an index.js. */
function app(name: string, manifest: Record<string, unknown>, code: string): string {
  const dir = join(work, 'src', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fractonica.app.json'), JSON.stringify({ name, start: 'node index.js', ...manifest }));
  writeFileSync(join(dir, 'index.js'), code);
  return dir;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor<T>(what: string, fn: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > until) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}

const logOf = async (name: string) => (await call<{ lines: string[] }>('app_logs', { name, lines: 500 })).lines;
const view = async (name: string) => (await call<{ apps: View[] }>('app_list', {})).apps.find((a) => a.name === name);

/** Stays up and says what it was started with. */
const STAYS = `
console.log('env ' + JSON.stringify({ app: process.env.FR_APP, url: process.env.FR_HUB_URL, token: process.env.FR_APP_TOKEN, data: process.env.DATA_DIR, node_env: process.env.NODE_ENV, port: process.env.PORT ?? null, options: process.env.NODE_OPTIONS, home: process.env.FR_HOME ?? null, greeting: process.env.GREETING ?? null, cwd: process.cwd() }));
setInterval(() => {}, 1000);
`;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fr-apps-hub-'));
  for (const k of ENV) {
    saved[k] = process.env[k];
  }
  process.env.FR_HOME = join(work, 'home');
  process.env.FR_APP_RUNNER = 'hub';
  delete process.env.FR_APP_FAKE_SYSTEMD;
  process.env.FR_APP_CHECK_MS = '300';
  process.env.FR_APP_RESTART_MS = '150';
  process.env.FR_APP_STOP_MS = '1500';
  mkdirSync(join(work, 'checkout', 'packages', 'sdk'), { recursive: true });
  const db = openDb(':memory:');
  hub = {
    db,
    jobs: new JobRunner(db),
    hubSourceDir: join(work, 'checkout'),
    run: { apiPort: 7520 },
    appServer: { appToken: () => 'test-token' },
    events: { publish: () => {} },
  } as unknown as HubContext;
});

afterAll(async () => {
  await stopApps(500);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
  rmSync(work, { recursive: true, force: true });
});

describe('apps the hub runs itself (no systemd)', { timeout: 30_000 }, () => {
  it('deploys a web app as a child process with the hub variables, and lists it', async () => {
    const r = await deploy('site', app('site', { kind: 'web', description: 'a test site', env: ['GREETING'] }, STAYS));
    expect(r.status, JSON.stringify(r.error)).toBe('completed');
    expect(r.result).toMatchObject({ name: 'site', runner: 'hub', unit: null, state: 'active', sub_state: 'running', port: 8100, restarts: 0 });
    const pid = r.result!.pid!;
    expect(alive(pid)).toBe(true);
    expect(r.result!.memory_bytes).toBeGreaterThan(1 << 20);

    const line = await waitFor('its first line', async () => (await logOf('site')).find((l) => l.includes(' env ')));
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z env /);
    const env = JSON.parse(line.slice(line.indexOf('{'))) as Record<string, string | null>;
    const home = join(work, 'home', 'apps', 'site');
    expect(env).toMatchObject({ app: 'site', url: 'ws://127.0.0.1:7520/app', token: 'test-token', data: join(home, 'data'), node_env: 'production', port: '8100', options: '--conditions=@fractonica/source', greeting: null });
    // The hub's own environment does not leak into an app.
    expect(env.home).toBeNull();
    expect(env.cwd).toContain(join('apps', 'site', 'releases'));
    expect((await logOf('site')).some((l) => l.includes(`hub: started (pid ${pid})`))).toBe(true);

    expect(statSync(join(home, 'env')).mode & 0o777).toBe(0o600);
    expect(existsSync(join(home, 'current', 'node_modules', '@fractonica', 'sdk'))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, 'run.json'), 'utf8'))).toMatchObject({ pid });
    expect(JSON.parse(readFileSync(join(work, 'home', 'apps', 'apps.json'), 'utf8')).apps).toEqual([{ name: 'site', kind: 'web', port: 8100, description: 'a test site' }]);
  });

  it('starts an app again after it exits, and counts it', async () => {
    // Exits twice, then stays: a count in DATA_DIR.
    const code = `
const fs = require('node:fs'); const f = process.env.DATA_DIR + '/runs';
const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1; fs.writeFileSync(f, String(n));
console.log('run ' + n);
if (n === 2 || n === 3) { setTimeout(() => process.exit(7), 20); } else { setInterval(() => {}, 1000); }
`;
    const r = await deploy('flaky', app('flaky', { kind: 'worker' }, code));
    expect(r.status, JSON.stringify(r.error)).toBe('completed');
    const first = r.result!.pid!;
    // A restart on purpose starts run 2, which exits; so does run 3; run 4 stays.
    await call('app_restart', { name: 'flaky' });
    expect(alive(first)).toBe(false);
    const v = await waitFor('run 4', async () => {
      const x = await view('flaky');
      return x?.state === 'active' && x.restarts === 2 ? x : null;
    });
    expect(v.pid).not.toBe(first);
    // Running is not yet having printed: wait for run 4's line.
    const log = await waitFor("run 4's line", async () => {
      const lines = await logOf('flaky');
      return lines.some((l) => l.endsWith(' run 4')) ? lines : null;
    });
    expect(log.filter((l) => / run \d$/.test(l)).map((l) => l.slice(-5))).toEqual(['run 1', 'run 2', 'run 3', 'run 4']);
    expect(log.filter((l) => l.includes('hub: it exited with code 7; starting it again in 0.15 s'))).toHaveLength(2);
  });

  it('rolls a release that does not stay up back to the one before', async () => {
    const ok = await deploy('roll', app('roll', { kind: 'worker', version: '1' }, "console.log('one'); setInterval(() => {}, 1000);"));
    expect(ok.status).toBe('completed');
    const bad = await deploy('roll', app('roll', { kind: 'worker', version: '2' }, "console.log('two'); process.exit(3);"));
    expect(bad.status).toBe('failed');
    expect(bad.error?.code).toBe('BUILD_FAILED');
    expect(bad.error?.message).toMatch(/did not stay running: .*rolled back to the previous release/);
    expect(bad.error?.message).toContain('two');
    const v = await waitFor('the release before', async () => {
      const x = await view('roll');
      return x?.state === 'active' ? x : null;
    });
    expect(v).toMatchObject({ runner: 'hub', state: 'active' });
    await waitFor('release one printing again', async () => (await logOf('roll')).filter((l) => l.endsWith(' one')).length === 2);
  });

  it('restarts an app with its new settings, and never returns their values', async () => {
    const before = (await view('site'))!.pid!;
    const v = await call<View>('app_env', { name: 'site', set: ['GREETING=hello "there"'] });
    expect(v.env).toEqual(['GREETING']);
    expect(JSON.stringify(v)).not.toContain('there');
    expect(v.pid).not.toBe(before);
    expect(alive(before)).toBe(false);
    const line = await waitFor('the line with the setting', async () => (await logOf('site')).filter((l) => l.includes(' env ')).find((l) => l.includes('there')));
    expect(JSON.parse(line.slice(line.indexOf('{'))).greeting).toBe('hello "there"');
    await expect(call('app_env', { name: 'site', set: ['PORT=1'] })).rejects.toThrow(/set by the hub/);
  });

  it('stops an app with what it started, keeps it stopped, and starts it again', async () => {
    // It starts a process of its own, which a stop has to reach too.
    const code = `
const c = require('node:child_process').spawn('sleep', ['300'], { stdio: 'ignore' });
console.log('child ' + c.pid);
setInterval(() => {}, 1000);
`;
    const r = await deploy('family', app('family', { kind: 'worker' }, code));
    expect(r.status, JSON.stringify(r.error)).toBe('completed');
    const pid = r.result!.pid!;
    const line = await waitFor('its child', async () => (await logOf('family')).find((l) => / child \d+$/.test(l)));
    const child = Number(line.split(' ').pop());
    expect(alive(child)).toBe(true);

    const stopped = await call<View>('app_stop', { name: 'family' });
    expect(stopped).toMatchObject({ state: 'inactive', pid: null });
    expect(alive(pid)).toBe(false);
    await waitFor('its child to go', () => !alive(child));
    expect(existsSync(join(work, 'home', 'apps', 'family', 'run.json'))).toBe(false);
    // Not started again by itself.
    await new Promise((res) => setTimeout(res, 400));
    expect((await view('family'))!.state).toBe('inactive');

    const started = await call<View>('app_start', { name: 'family' });
    expect(started.state).toBe('active');
    expect(started.pid).not.toBe(pid);
  });

  it('kills an app that ignores SIGTERM', async () => {
    const r = await deploy('stubborn', app('stubborn', { kind: 'worker' }, "process.on('SIGTERM', () => console.log('no')); setInterval(() => {}, 1000);"));
    const pid = r.result!.pid!;
    process.env.FR_APP_STOP_MS = '300';
    try {
      await call('app_stop', { name: 'stubborn' });
    } finally {
      process.env.FR_APP_STOP_MS = '1500';
    }
    expect(alive(pid)).toBe(false);
    expect((await logOf('stubborn')).some((l) => l.includes('hub: still running 0.3 s after SIGTERM: SIGKILL'))).toBe(true);
  });

  it('follows a log: the last lines and a cursor, then only what came after it', async () => {
    const code = "let n = 0; setInterval(() => console.log('tick ' + ++n), 100);";
    expect((await deploy('ticker', app('ticker', { kind: 'worker' }, code))).status).toBe('completed');
    const first = await call<{ lines: string[]; next: string }>('app_logs_wait', { name: 'ticker', lines: 3 });
    expect(first.lines.length).toBeGreaterThan(0);
    expect(first.lines.length).toBeLessThanOrEqual(3);
    expect(first.next).toMatch(/^h[0-9a-z]+\.\d+$/);
    const t0 = Date.now();
    const more = await call<{ lines: string[]; next: string }>('app_logs_wait', { name: 'ticker', after: first.next, wait_s: 10 });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(more.lines.length).toBeGreaterThan(0);
    const num = (l: string) => Number(/tick (\d+)$/.exec(l)?.[1]);
    const seen = first.lines.filter((l) => l.includes('tick')).map(num);
    expect(Math.min(...more.lines.map(num))).toBeGreaterThan(Math.max(0, ...seen));
    expect(more.next).not.toBe(first.next);
    // A cursor this hub does not know: the latest lines, at once.
    const again = await call<{ lines: string[]; next: string }>('app_logs_wait', { name: 'ticker', after: 'h0.5', lines: 2, wait_s: 10 });
    expect(again.lines).toHaveLength(2);
    // Nothing new: it waits, then answers with no lines and the same cursor.
    await call('app_stop', { name: 'ticker' });
    const at = (await call<{ next: string }>('app_logs_wait', { name: 'ticker' })).next;
    const t1 = Date.now();
    const none = await call<{ lines: string[]; next: string }>('app_logs_wait', { name: 'ticker', after: at, wait_s: 1 });
    expect(none).toMatchObject({ lines: [], next: at });
    expect(Date.now() - t1).toBeGreaterThanOrEqual(900);
    await expect(call('app_logs_wait', { name: 'nobody' })).rejects.toThrow(/no app named nobody/);
  });

  it("gives a dev run the deployed app's variables, port and data folder", async () => {
    const dev = await call<{ env: Record<string, string>; secret: string[]; port: number; data_dir: string; runner: string; deployed: boolean; state: string | null }>('app_dev_env', { name: 'site', kind: 'web' });
    const data = join(work, 'home', 'apps', 'site', 'data');
    expect(dev).toMatchObject({ port: 8100, data_dir: data, runner: 'hub', deployed: true, state: 'active', secret: ['FR_APP_TOKEN'] });
    expect(dev.env).toEqual({ FR_APP: 'site', FR_HUB_URL: 'ws://127.0.0.1:7520/app', FR_APP_TOKEN: 'test-token', DATA_DIR: data, NODE_ENV: 'development', NODE_OPTIONS: '--conditions=@fractonica/source', PORT: '8100' });
    // An app that is not deployed: the next free port, no state; a worker has no port.
    expect(await call('app_dev_env', { name: 'fresh', kind: 'web' })).toMatchObject({ port: 8101, deployed: false, state: null });
    expect(await call('app_dev_env', { name: 'fresh', kind: 'web', port: 8310 })).toMatchObject({ port: 8310 });
    const worker = await call<{ port: number | null; env: Record<string, string> }>('app_dev_env', { name: 'bot', kind: 'worker' });
    expect(worker.port).toBeNull();
    expect(worker.env.PORT).toBeUndefined();
    await expect(call('app_dev_env', { name: 'fresh', kind: 'web', port: 8100 })).rejects.toThrow(/already another app's/);
  });

  it('stops its apps with the hub and starts the enabled ones with the next', async () => {
    const pids = new Map<string, number>();
    for (const name of ['site', 'roll', 'flaky']) {
      pids.set(name, (await view(name))!.pid!);
    }
    await stopApps(1000); // the hub stops
    for (const [name, pid] of pids) {
      expect(alive(pid), name).toBe(false);
    }
    await restoreApps(hub); // the next hub starts
    for (const name of pids.keys()) {
      const v = (await view(name))!;
      expect(v.state, name).toBe('active');
      expect(v.pid, name).not.toBe(pids.get(name));
    }
    // Stopped on purpose before: still stopped.
    expect((await view('stubborn'))!.state).toBe('inactive');
    expect((await view('ticker'))!.state).toBe('inactive');
  });

  it('stops an app a dead hub left running before it starts it again', async () => {
    // Another process plays the hub that dies: it starts the app with the runner, then is killed outright.
    const home = join(work, 'home', 'apps', 'orphan');
    mkdirSync(join(home, 'releases', 'r1'), { recursive: true });
    writeFileSync(join(home, 'releases', 'r1', 'index.js'), "console.log('up ' + process.pid); setInterval(() => {}, 1000);");
    execFileSync('ln', ['-s', join('releases', 'r1'), join(home, 'current')]);
    const rec = { kind: 'worker', start: 'node index.js', description: null, version: null, bundle: 'x', release: 'r1', previous: null, port: null, env_required: [], deployed_at: '', enabled: true };
    const script = join(work, 'old-hub.mjs');
    writeFileSync(
      script,
      `const { HubRunner } = await import(${JSON.stringify(pathToFileURL(RUNNER_HUB).href)});
const r = new HubRunner();
await r.apply('orphan', ${JSON.stringify(rec)}, [['FR_APP', 'orphan']], false);
console.log('pid ' + (await r.state('orphan')).pid);
setInterval(() => {}, 1000);
`,
    );
    const old = spawn(process.execPath, ['--conditions=@fractonica/source', script], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    old.stdout.on('data', (d: Buffer) => (out += d.toString()));
    const left = Number((await waitFor('the old hub to start it', () => /pid (\d+)/.exec(out)))[1]);
    expect(alive(left)).toBe(true);
    old.kill('SIGKILL');
    await new Promise((res) => old.once('exit', res));
    expect(alive(left)).toBe(true); // left running, as after a hub that died

    const next = new HubRunner();
    try {
      await next.apply('orphan', rec as never, [['FR_APP', 'orphan']], false);
      expect(alive(left)).toBe(false);
      const st = await next.state('orphan');
      expect(st.state).toBe('active');
      expect(st.pid).not.toBe(left);
      expect((await next.logs('orphan', 50)).some((l) => l.includes(`found it still running from a hub before this one (pid ${left})`))).toBe(true);
    } finally {
      await next.stopAll(500);
    }
  });

  it('removes an app: its process and releases go, its data and settings stay unless purged', async () => {
    const pid = (await view('site'))!.pid!;
    writeFileSync(join(work, 'home', 'apps', 'site', 'data', 'keep.txt'), 'x');
    expect(await call('app_remove', { name: 'site' })).toMatchObject({ removed: true, purged: false });
    expect(alive(pid)).toBe(false);
    const home = join(work, 'home', 'apps', 'site');
    expect(existsSync(join(home, 'current'))).toBe(false);
    expect(existsSync(join(home, 'log'))).toBe(false);
    expect(existsSync(join(home, 'data', 'keep.txt'))).toBe(true);
    expect(existsSync(join(home, 'settings.env'))).toBe(true);
    await call('app_remove', { name: 'roll', purge: true });
    expect(existsSync(join(work, 'home', 'apps', 'roll'))).toBe(false);
    expect(await view('site')).toBeUndefined();
  });
});
