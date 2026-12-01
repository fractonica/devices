// APPS-2 (design apps-a2) through the real CLI and real hubs: `fr app new`, `fr app deploy` to a hub that runs its
// apps itself, `fr app logs --follow`, `fr app dev` (the hub's variables, a restart on a change, the deployed copy
// stopped and started again, the token in no output), the apps stopping and starting with the hub, and a deploy to
// another hub of the network with `fr --at`. The hubs are private ones (ephemeral ports, FR_HOME in a temp dir, no USB
// ports), their apps on ports found free here.
import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type RealHub, startRealHub } from '../../hub/test/real-hub.ts';
import { devIgnores } from '../src/app-dev.ts';
import { newAppFiles } from '../src/app-new.ts';
import { AppManifestSchema } from '../../protocol/src/index.ts';

const MAIN = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main.ts');
/** The hubs run their apps themselves whatever this machine has, check a deploy for half a second and restart fast. */
const HUB_ENV = { FR_APP_RUNNER: 'hub', FR_APP_CHECK_MS: '500', FR_APP_RESTART_MS: '300', FR_APP_STOP_MS: '2000' };

let work = '';

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => res(port));
    });
  });
}

const cliEnv = (hub: RealHub, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, FR_HUB: hub.url, FR_HOME: hub.home, ...extra };
  delete env.FR_APP_TOKEN;
  delete env.FR_HUB_URL;
  delete env.DATA_DIR;
  delete env.PORT;
  return env;
};

/** `fr <args>` against `hub`, to its end. */
function fr(hub: RealHub, args: string[], opts: { cwd?: string; env?: Record<string, string>; timeoutMs?: number } = {}) {
  const r = spawnSync(process.execPath, ['--conditions=@fractonica/source', MAIN, ...args], { cwd: opts.cwd ?? work, env: cliEnv(hub, opts.env), encoding: 'utf8', timeout: opts.timeoutMs ?? 60_000 });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

interface Running {
  child: ChildProcessWithoutNullStreams;
  got: { out: string; err: string };
  exited: Promise<number | null>;
}

/** `fr <args>` left running: its output so far and its exit. */
function frLive(hub: RealHub, args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Running {
  const child = spawn(process.execPath, ['--conditions=@fractonica/source', MAIN, ...args], { cwd: opts.cwd ?? work, env: cliEnv(hub, opts.env) });
  const got = { out: '', err: '' };
  child.stdout.on('data', (d: Buffer) => (got.out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (got.err += d.toString()));
  return { child, got, exited: new Promise((res) => child.once('exit', (code) => res(code))) };
}

async function waitFor<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > until) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface View {
  name: string;
  runner: string;
  unit: string | null;
  state: string;
  pid: number | null;
  port: number | null;
  data_dir: string;
}

const apps = (hub: RealHub, at?: string): View[] => {
  const r = fr(hub, [...(at ? ['--at', at] : []), '--json', 'app', 'ls']);
  return (JSON.parse(r.out) as { data: { apps: View[] } }).data.apps;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const getJson = async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(3000) })).json();

/** Writes `fr app new <name> --web` into the work dir and pins its port, so it never meets an app of this machine. */
async function newWebApp(hub: RealHub, name: string): Promise<{ dir: string; port: number }> {
  const made = fr(hub, ['app', 'new', name, '--web']);
  expect(made.code, made.err).toBe(0);
  const dir = join(work, name);
  const port = await freePort();
  const file = join(dir, 'fractonica.app.json');
  writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), port }, null, 2)}\n`);
  return { dir, port };
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'fr-app-dev-'));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('devIgnores', () => {
  it('leaves out dependencies, git, the old in-folder data and editor scratch files', () => {
    for (const f of ['node_modules/x/index.js', 'lib/node_modules/y.js', '.git/HEAD', 'data/players.json', '.DS_Store', 'lib/.#race.mjs', 'server.mjs~', 'lib/.race.mjs.swp', '4913']) {
      expect(devIgnores(f), f).toBe(true);
    }
    for (const f of ['server.mjs', 'lib/race.mjs', 'fractonica.app.json', 'public/index.html', 'lib/data.mjs']) {
      expect(devIgnores(f), f).toBe(false);
    }
  });
});

describe('fr app new', () => {
  it('writes a manifest that passes, and files named by it', () => {
    for (const web of [false, true]) {
      const files = newAppFiles('my-app', web);
      const manifest = AppManifestSchema.parse(JSON.parse(files.find((f) => f.path === 'fractonica.app.json')!.text));
      expect(manifest).toMatchObject({ name: 'my-app', kind: web ? 'web' : 'worker', version: '0.1.0' });
      expect(files.map((f) => f.path)).toContain(manifest.start.replace(/^node /, ''));
      expect(files.find((f) => f.path === manifest.start.replace(/^node /, ''))!.text).toContain("import { startApp } from '@fractonica/sdk/app';");
    }
  });
});

describe('apps through the CLI on a hub that runs them itself', { timeout: 120_000 }, () => {
  let hub: RealHub;
  let dir = '';
  let port = 0;
  let token = '';

  beforeAll(async () => {
    hub = await startRealHub({ env: HUB_ENV });
  }, 60_000);
  afterAll(async () => {
    await hub?.stop();
  }, 30_000);

  it('new: a folder that is an app, whose own test passes; refuses a bad name and a folder with something in it', async () => {
    ({ dir, port } = await newWebApp(hub, 'demo-web'));
    expect(readdirSync(dir).sort()).toEqual(['README.md', 'fractonica.app.json', 'lib', 'server.mjs', 'test']);
    const tested = spawnSync(process.execPath, ['--test', join('test', 'summary.test.mjs')], { cwd: dir, encoding: 'utf8' });
    expect(tested.status, tested.stdout + tested.stderr).toBe(0);
    expect(fr(hub, ['app', 'new', 'Bad_Name']).code).not.toBe(0);
    const again = fr(hub, ['app', 'new', 'demo-web', '--web']);
    expect(again.code).not.toBe(0);
    expect(again.err).toMatch(/exists and is not empty/);
  });

  it('deploy: the hub runs it as a process, it answers on its port and reads the hub through the SDK', async () => {
    const r = fr(hub, ['app', 'deploy', dir]);
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.err).toContain(`uploading to ${hub.url}`);
    const v = apps(hub).find((a) => a.name === 'demo-web')!;
    expect(v).toMatchObject({ runner: 'hub', unit: null, state: 'active', port });
    expect(alive(v.pid!)).toBe(true);
    const body = (await waitFor('its API', () => getJson(`http://127.0.0.1:${port}/api/devices`).catch(() => null))) as { devices: unknown[] };
    expect(body).toEqual({ devices: [] });
    token = (JSON.parse(readFileSync(join(hub.home, 'secrets.json'), 'utf8')) as { app_token: string }).app_token;
    expect(token.length).toBeGreaterThan(30);
  });

  it('logs: the last lines, and --follow prints what comes after', async () => {
    const once = fr(hub, ['app', 'logs', 'demo-web', '--lines', '50']);
    expect(once.code, once.err).toBe(0);
    expect(once.out).toMatch(/hub: started \(pid \d+\)/);
    expect(once.out).toMatch(/demo-web 0\.1\.0 on port \d+/);

    const live = frLive(hub, ['app', 'logs', 'demo-web', '--follow', '--lines', '5']);
    try {
      await waitFor('the lines there already', () => live.got.out.includes('on port'));
      const before = live.got.out.length;
      expect(fr(hub, ['app', 'restart', 'demo-web']).code).toBe(0);
      await waitFor('the restart in the followed log', () => /hub: started \(pid \d+\)/.test(live.got.out.slice(before)));
      expect(live.child.exitCode).toBeNull();
    } finally {
      live.child.kill('SIGINT');
      await live.exited;
    }
    const bad = fr(hub, ['app', 'logs', 'demo-web', '--lines', 'many']);
    expect(bad.code).not.toBe(0);
  });

  it('dev: runs the folder with the hub variables, starts it again on a change, and gives the port back to the deployed copy', async () => {
    const deployed = apps(hub).find((a) => a.name === 'demo-web')!.pid!;
    // The app also says what it was given, without the token's value.
    writeFileSync(
      join(dir, 'lib', 'summary.mjs'),
      `${readFileSync(join(dir, 'lib', 'summary.mjs'), 'utf8')}\nconsole.log('given ' + JSON.stringify({ env: process.env.NODE_ENV, data: process.env.DATA_DIR, token: (process.env.FR_APP_TOKEN ?? '').length, panel: process.env.PANEL ?? null }));\n`,
    );
    const dev = frLive(hub, ['app', 'dev', dir], { env: { PANEL: 'off' } });
    try {
      await waitFor('dev to start it', () => dev.got.out.includes('on port'), 20_000);
      expect(dev.got.err).toContain('demo-web is deployed and running on this hub: stopping it while dev runs');
      expect(alive(deployed)).toBe(false);
      expect(apps(hub).find((a) => a.name === 'demo-web')!.state).toBe('inactive');
      const given = JSON.parse(/given (\{.*\})/.exec(dev.got.out)![1]!) as Record<string, unknown>;
      expect(given).toEqual({ env: 'development', data: join(hub.home, 'apps', 'demo-web', 'data'), token: token.length, panel: 'off' });
      expect(await getJson(`http://127.0.0.1:${port}/api/devices`)).toEqual({ devices: [] });

      // A saved file starts it again; one under node_modules does not.
      const starts = () => dev.got.out.split('on port').length - 1;
      expect(starts()).toBe(1);
      writeFileSync(join(dir, 'server.mjs'), `${readFileSync(join(dir, 'server.mjs'), 'utf8')}\n// edited\n`);
      await waitFor('the second start', () => starts() === 2);
      expect(dev.got.err).toMatch(/server\.mjs changed: starting demo-web again/);
      expect(await waitFor('it to answer again', () => getJson(`http://127.0.0.1:${port}/api/devices`).catch(() => null))).toEqual({ devices: [] });

      // An app that exits by itself is not started again until the next change.
      writeFileSync(join(dir, 'server.mjs'), `${readFileSync(join(dir, 'server.mjs'), 'utf8')}\nsetTimeout(() => process.exit(3), 300);\n`);
      await waitFor('its exit to be said', () => dev.got.err.includes('demo-web exited with code 3: waiting for a change'));
      writeFileSync(join(dir, 'server.mjs'), readFileSync(join(dir, 'server.mjs'), 'utf8').replace('\nsetTimeout(() => process.exit(3), 300);\n', '\n'));
      await waitFor('the start after the fix', () => starts() === 4);
    } finally {
      dev.child.kill('SIGINT');
    }
    expect(await dev.exited).toBe(0);
    // The token is in no output of dev.
    expect(dev.got.out + dev.got.err).not.toContain(token);
    expect(dev.got.err).toContain('starting the deployed demo-web again');
    const back = await waitFor('the deployed copy', () => {
      const v = apps(hub).find((a) => a.name === 'demo-web');
      return v?.state === 'active' ? v : null;
    });
    expect(back.pid).not.toBe(deployed);
    expect(await waitFor('the deployed copy to answer', () => getJson(`http://127.0.0.1:${port}/api/devices`).catch(() => null))).toEqual({ devices: [] });
  });

  it('dev: refuses another hub by name, a folder that is no app, and a hub that is not there', () => {
    const at = fr(hub, ['--at', 'uriel', 'app', 'dev', dir]);
    expect(at.code).not.toBe(0);
    expect(at.err).toMatch(/runs the app on this machine.*fr --at uriel app deploy/s);
    const none = fr(hub, ['app', 'dev', work]);
    expect(none.code).not.toBe(0);
    expect(none.err).toMatch(/fractonica\.app\.json is missing/);
    const gone = fr(hub, ['app', 'dev', dir], { env: { FR_HUB: 'http://127.0.0.1:9' } });
    expect(gone.code).not.toBe(0);
    expect(gone.err).toMatch(/no hub at http:\/\/127\.0\.0\.1:9/);
  });

  it('the apps stop with the hub and start with the next one', async () => {
    const pid = apps(hub).find((a) => a.name === 'demo-web')!.pid!;
    await hub.halt();
    await waitFor('the app to stop with the hub', () => !alive(pid));
    await hub.start();
    const v = await waitFor('the app with the next hub', () => {
      const x = apps(hub).find((a) => a.name === 'demo-web');
      return x?.state === 'active' ? x : null;
    });
    expect(v.pid).not.toBe(pid);
    expect(await waitFor('it to answer', () => getJson(`http://127.0.0.1:${port}/api/devices`).catch(() => null))).toEqual({ devices: [] });
    expect(fr(hub, ['app', 'rm', 'demo-web', '--purge']).code).toBe(0);
    expect(alive(v.pid!)).toBe(false);
    expect(existsSync(join(hub.home, 'apps', 'demo-web'))).toBe(false);
  });
});

describe('an app deployed to another hub of the network', { timeout: 120_000 }, () => {
  let a: RealHub;
  let b: RealHub;

  beforeAll(async () => {
    [a, b] = await Promise.all([startRealHub({ env: HUB_ENV }), startRealHub({ env: HUB_ENV })]);
    await a.api.ok('hub_name_set', { name: 'hub-a' });
    await b.api.ok('hub_name_set', { name: 'hub-b' });
    await a.api.ok('network_set', { ssid: 'lab-wifi' });
    await b.api.ok('network_join', { hub: a.url });
    await waitFor('the link', async () => {
      const r = await a.api.call<{ peers: { name: string; reachable: boolean }[] }>('hub_peers');
      return r.ok && r.data!.peers.some((p) => p.name === 'hub-b' && p.reachable);
    }, 30_000);
  }, 90_000);
  afterAll(async () => {
    await Promise.all([a?.stop(), b?.stop()]);
  }, 30_000);

  it('fr --at <hub> app deploy puts it on that hub through the link, and its commands and log follow it there', async () => {
    const { dir, port } = await newWebApp(a, 'far-web');
    // Past one control message of the link (256 KiB), so the upload travels as data frames.
    writeFileSync(join(dir, 'lib', 'ballast.bin'), Buffer.alloc(700 * 1024, 7).map((_, i) => (i * 31) & 0xff));
    const r = fr(a, ['--at', 'hub-b', 'app', 'deploy', dir]);
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.err).toContain(`uploading to hub hub-b (through ${a.url})`);
    expect(apps(a)).toEqual([]);
    const v = apps(a, 'hub-b').find((x) => x.name === 'far-web')!;
    expect(v).toMatchObject({ runner: 'hub', state: 'active', port });
    expect(v.data_dir).toBe(join(b.home, 'apps', 'far-web', 'data'));
    expect(readFileSync(join(b.home, 'apps', 'far-web', 'current', 'lib', 'ballast.bin')).length).toBe(700 * 1024);
    expect(await waitFor('its API', () => getJson(`http://127.0.0.1:${port}/api/devices`).catch(() => null))).toEqual({ devices: [] });

    const live = frLive(a, ['--at', 'hub-b', 'app', 'logs', 'far-web', '--follow']);
    try {
      await waitFor('its log through the link', () => live.got.out.includes('far-web 0.1.0 on port'));
    } finally {
      live.child.kill('SIGINT');
      await live.exited;
    }
    expect(fr(a, ['--at', 'hub-b', 'app', 'stop', 'far-web']).code).toBe(0);
    expect(alive(v.pid!)).toBe(false);
  });
});
