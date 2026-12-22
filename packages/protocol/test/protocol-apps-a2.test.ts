// APPS-2 (design apps-a2): apps on every hub. Two ops at the end of the registry (app_dev_env, app_logs_wait), the
// runner an app's view names, and the REGISTRY_HASH they move.
import { describe, expect, it } from 'vitest';

import { APP_DEV_OPS, APP_HOST_OPS, APP_RUNNERS, AppViewSchema, findOp, MAX_WAIT_S, type OpDef, OPS, REGISTRY_HASH, registryHashOf, registryInputsHashOf } from '../src/index.ts';
import { beforePhone } from './before-phone.ts';
import { beforeSpec3 } from './before-spec3.ts';

const NAMES = ['app_dev_env', 'app_logs_wait'];

const VIEW = {
  name: 'tap-race',
  kind: 'web',
  description: null,
  version: '0.2.0',
  bundle: '0123456789ab',
  state: 'active',
  sub_state: 'running',
  pid: 4242,
  memory_bytes: 50 << 20,
  restarts: 0,
  port: 8310,
  url: 'http://192.0.2.10:8310/',
  deployed_at: '2026-12-01T00:00:00.000Z',
  env: [],
  env_missing: [],
  dir: '/h/apps/tap-race/current',
  data_dir: '/h/apps/tap-race/data',
};

describe('APPS-2 ops (design apps-a2 §5)', () => {
  it('adds two read ops at the end, on `fr app dev` and `fr app logs-wait`, and moves REGISTRY_HASH', () => {
    // WIRING-2 adds device_pins after them (protocol-wiring-w2.test.ts), UNIFY-1 the record ops (protocol-records.test.ts).
    const ops = beforePhone(OPS).filter((o) => !/^device_pins$|^record_|^client_(list|update|revoke)$|^pairing_make$/.test(o.name)) as readonly OpDef[];
    expect(ops).toHaveLength(138);
    expect(ops.slice(-2).map((o) => o.name)).toEqual(NAMES);
    expect(APP_DEV_OPS.map((o) => o.name)).toEqual(NAMES);
    expect(findOp('app_dev_env')).toMatchObject({ target: 'hub', kind: 'query', tier: 'read', cli: { path: ['app', 'dev'] } });
    expect(findOp('app_logs_wait')).toMatchObject({ target: 'hub', kind: 'wait', tier: 'read', cli: { path: ['app', 'logs-wait'], positional: ['name'] } });
    for (const n of NAMES) {
      expect(findOp(n)!.summary.length, n).toBeLessThan(1000);
    }
    // The ops before them keep their inputs: APP_HOST_OPS is still the ten of UNOQ-2.
    expect(APP_HOST_OPS).toHaveLength(10);
    expect(registryInputsHashOf(beforeSpec3(ops))).toBe('c16263281979');
    expect(registryHashOf(beforeSpec3(ops))).toBe('534060f1fbfe');
    expect(REGISTRY_HASH).not.toBe('534060f1fbfe');
  });

  it('checks the inputs', () => {
    const dev = findOp('app_dev_env')!.input;
    expect(dev.parse({ name: 'tap-race', kind: 'web', port: 8310 })).toEqual({ name: 'tap-race', kind: 'web', port: 8310 });
    expect(dev.parse({ name: 'bot', kind: 'worker' })).toEqual({ name: 'bot', kind: 'worker' });
    for (const bad of [{ name: 'Bot', kind: 'worker' }, { name: 'bot' }, { name: 'bot', kind: 'web', port: 80 }, { name: 'bot', kind: 'daemon' }]) {
      expect(dev.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const logs = findOp('app_logs_wait')!.input;
    expect(logs.parse({ name: 'bot' })).toEqual({ name: 'bot', lines: 100, wait_s: 20 });
    expect(logs.parse({ name: 'bot', after: 'h1a2b.17', lines: 5, wait_s: 0 })).toEqual({ name: 'bot', after: 'h1a2b.17', lines: 5, wait_s: 0 });
    for (const bad of [{ name: 'bot', wait_s: MAX_WAIT_S + 1 }, { name: 'bot', lines: 0 }, { name: 'bot', after: '' }, { name: 'bot', after: 'x'.repeat(513) }]) {
      expect(logs.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("an app's view names its runner, and has no unit when the hub runs it", () => {
    expect(APP_RUNNERS).toEqual(['systemd', 'hub']);
    expect(AppViewSchema.safeParse({ ...VIEW, runner: 'hub', unit: null }).success).toBe(true);
    expect(AppViewSchema.safeParse({ ...VIEW, runner: 'systemd', unit: 'fr-app-tap-race.service' }).success).toBe(true);
    expect(AppViewSchema.safeParse({ ...VIEW, unit: null }).success).toBe(false);
    expect(AppViewSchema.safeParse({ ...VIEW, runner: 'launchd', unit: null }).success).toBe(false);
  });

  it('no summary says apps need systemd any more', () => {
    for (const o of [...APP_HOST_OPS, ...APP_DEV_OPS]) {
      expect(o.summary, o.name).not.toMatch(/ENV_MISSING on a hub without systemd|Empty on a hub without systemd/);
    }
  });
});
