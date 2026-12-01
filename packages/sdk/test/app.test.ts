// @fractonica/sdk/app (design apps-a2 D5): appEnv reads the hub's variables, and startApp, run as a hub app is (its
// own process, the variables in its environment), connects to a scripted `/app`, reads its manifest's version, stops
// on SIGTERM after its onStop functions, and says how to run it when the variables are missing.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import { CATALOG_HASH } from '@fractonica/sdk';
import { appEnv, AppEnvError } from '@fractonica/sdk/app';

const APP_TS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app.ts');
const work = mkdtempSync(join(tmpdir(), 'fr-sdk-app-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('appEnv', () => {
  const full = { FR_APP: 'tap-race', FR_HUB_URL: 'ws://127.0.0.1:7420/app', FR_APP_TOKEN: 't', DATA_DIR: '/d', PORT: '8310', NODE_ENV: 'production' };

  it("reads the hub's variables", () => {
    expect(appEnv(full)).toEqual({ name: 'tap-race', hubUrl: 'ws://127.0.0.1:7420/app', token: 't', dataDir: '/d', port: 8310, dev: false });
    expect(appEnv({ ...full, PORT: undefined, NODE_ENV: 'development' })).toMatchObject({ port: null, dev: true });
  });

  it('names what is missing and how to run the app', () => {
    try {
      appEnv({ PORT: '8310' });
      throw new Error('it did not throw');
    } catch (e) {
      expect(e).toBeInstanceOf(AppEnvError);
      expect((e as AppEnvError).missing).toEqual(['FR_HUB_URL', 'FR_APP_TOKEN', 'DATA_DIR']);
      expect((e as Error).message).toMatch(/fr app dev/);
      expect((e as Error).message).not.toContain('\n');
    }
    expect(() => appEnv({ ...full, FR_APP_TOKEN: '' })).toThrow(/FR_APP_TOKEN, and it is not set/);
    expect(() => appEnv({ ...full, PORT: 'http' })).toThrow(/not a port number/);
  });
});

/** A folder with a manifest and a program on startApp, as an app's folder is. */
function appFolder(name: string): string {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fractonica.app.json'), JSON.stringify({ name, kind: 'web', start: 'node main.mjs', version: '1.2.3' }));
  writeFileSync(
    join(dir, 'main.mjs'),
    `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { startApp } = await import(${JSON.stringify(pathToFileURL(APP_TS).href)});
const app = await startApp();
app.onStop(() => writeFileSync(join(app.dataDir, 'stopped'), 'first'));
app.onStop(async () => { await new Promise((r) => setTimeout(r, 20)); writeFileSync(join(app.dataDir, 'order'), 'last added runs first'); });
console.log('ready ' + JSON.stringify({ name: app.name, port: app.port, dataDir: app.dataDir, version: app.version, dev: app.dev, devices: app.hub.devices.all().map((d) => d.alias) }));
setInterval(() => {}, 1000);
`,
  );
  return dir;
}

function run(dir: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--conditions=@fractonica/source', 'main.mjs'], { cwd: dir, env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const got = { out: '', err: '' };
  child.stdout.on('data', (d: Buffer) => (got.out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (got.err += d.toString()));
  return { child, got, exited: once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]> };
}

describe('startApp', { timeout: 20_000 }, () => {
  it('connects with the token, gives the port, data folder and version, and stops on SIGTERM after its onStop functions', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(wss, 'listening');
    const hellos: { token?: string }[] = [];
    wss.on('connection', (ws) => {
      ws.on('message', (data) => {
        const f = JSON.parse(String(data)) as { t: string; token?: string };
        if (f.t === 'hello') {
          hellos.push(f);
          ws.send(
            JSON.stringify({
              t: 'welcome',
              v: 1,
              catalog_hash: CATALOG_HASH,
              registry_rev: '0a1b2c3d',
              hub_run: 1,
              t_hub_us: 1,
              cursor: 'c:1.1',
              devices: [{ id: '02f200000001', alias: 'pad-c6', online: true, presence: 'online', profile: 'c6-pad', fw: null, caps: [], props: {} }],
            }),
          );
        }
      });
    });
    const dir = appFolder('good');
    const data = join(work, 'good-data', 'deep');
    const { child, got, exited } = run(dir, { FR_APP: 'good', FR_HUB_URL: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/app`, FR_APP_TOKEN: 'tok-app', DATA_DIR: data, PORT: '8123', NODE_ENV: 'development' });
    try {
      const until = Date.now() + 10_000;
      while (!got.out.includes('ready ') && child.exitCode === null && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(got.out, got.err).toContain('ready ');
      expect(JSON.parse(got.out.slice(got.out.indexOf('{')))).toEqual({ name: 'good', port: 8123, dataDir: data, version: '1.2.3', dev: true, devices: ['pad-c6'] });
      expect(hellos).toHaveLength(1);
      expect(hellos[0]!.token).toBe('tok-app');
      // It made its data folder.
      expect(existsSync(data)).toBe(true);
      child.kill('SIGTERM');
      const [code, signal] = await exited;
      expect({ code, signal }).toEqual({ code: 0, signal: null });
      expect(readFileSync(join(data, 'stopped'), 'utf8')).toBe('first');
      expect(readFileSync(join(data, 'order'), 'utf8')).toBe('last added runs first');
      // Its own goodbye is not reported as link trouble.
      expect(got.err).not.toMatch(/disconnected|connecting again/);
    } finally {
      child.kill('SIGKILL');
      await new Promise((r) => wss.close(r));
    }
  });

  it('started by hand, says in one line how to run it and exits 78', async () => {
    const { got, exited } = run(appFolder('bare'), {});
    const [code] = await exited;
    expect(code).toBe(78);
    expect(got.out).toBe('');
    expect(got.err.trim().split('\n')).toHaveLength(1);
    expect(got.err).toMatch(/Fractonica hub app.*FR_HUB_URL, FR_APP_TOKEN, DATA_DIR.*fr app dev/);
  });
});
