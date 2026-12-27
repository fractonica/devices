// The wake schedule (design device-apps-d3) with a clock and screens of the test's: who is in front when, and what comes
// back. Against a real hub and a real screen: device-apps.test.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const screen = { online: true, refuses: false, showing: 'clock', shows: [] as string[] };
vi.mock('../src/screens/send.ts', () => ({ sendShow: async (_h: unknown, _d: unknown, _i: string, a: { text: string }) => (screen.refuses ? { status: 'unsupported' } : (screen.shows.push(a.text), { status: 'ok' })) }));
vi.mock('../src/screens/index.ts', () => ({ screensOf: () => ({ clear: () => undefined }) }));
vi.mock('../src/flow/refs.ts', () => ({ isOnline: () => screen.online, propertiesOf: () => ({ 'screen.showing': screen.showing }) }));

const { DeviceApps } = await import('../src/device-apps/index.ts');
type Apps = InstanceType<typeof DeviceApps>;

const H = 58_500;
const START = 77 * H * 1000;
const PEAK = START + H / 4;
const dev = { device_id: 'd', alias: 'kitchen' } as never;
let apps: Apps;
let blink = START;
let home: string;
const before = process.env.FR_HOME;

beforeEach(async () => {
  Object.assign(screen, { online: true, refuses: false, showing: 'clock', shows: [] });
  process.env.FR_HOME = home = mkdtempSync(join(tmpdir(), 'wake-'));
  blink = START;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
  apps = await fresh();
});
afterEach(() => {
  apps.stop();
  vi.useRealTimers();
  if (before === undefined) {
    delete process.env.FR_HOME;
  } else {
    process.env.FR_HOME = before;
  }
  rmSync(home, { recursive: true, force: true });
});
async function fresh(): Promise<Apps> {
  const a = new DeviceApps({ registry: { get: () => dev }, events: { subscribe: () => () => undefined } } as never);
  await a.start({ now: () => blink, ms: (b) => Date.now() + (b - blink) * 311 });
  return a;
}
/** The time is now this; timers that are due by then have gone off. */
async function to(b: number): Promise<void> {
  blink = b;
  await vi.advanceTimersByTimeAsync(61_000);
}
const launch = (app: string) => apps.launch(dev, 'screen', app);
const front = () => apps.runs().find((r) => r.state !== 'background')?.app ?? null;

it('comes at its moment and goes after its time; the one before is back', async () => {
  await launch('reader');
  await launch('mixer');
  apps.set('reader', 'wake', 'helion peak for 5λ');
  await to(PEAK - 1);
  expect(front()).toBe('mixer');
  await to(PEAK);
  expect(front()).toBe('reader');
  expect(apps.view(apps.run('d', 'reader')!)).toMatchObject({ state: 'front', woken: true });
  await to(PEAK + 324);
  expect(front()).toBe('reader');
  await to(PEAK + 325);
  expect(front()).toBe('mixer');
  expect(apps.view(apps.run('d', 'mixer')!)).not.toHaveProperty('woken');
  await to(PEAK + H);
  expect(front()).toBe('reader');
  expect(screen.shows).toEqual(['Reader', 'Mixer', 'Reader', 'Mixer', 'Reader']);
});

it('closed before its time it stays away until the next, and the one before is back; without a time it waits for that', async () => {
  await launch('reader');
  await launch('mixer');
  apps.set('reader', 'wake', 'helion peak for 5λ; helion valley');
  await to(PEAK + 3);
  apps.close('d', 'reader');
  await to(PEAK + 9);
  expect(front()).toBe('mixer');
  await to(START + (3 * H) / 4);
  expect(front()).toBe('reader');
  await to(START + H);
  expect(front()).toBe('reader');
  const r = apps.run('d', 'reader')!;
  apps.said('d', 'reader', r.show_id, 'background'); // the person at the device
  await to(START + H + 1);
  expect(front()).toBe('mixer');
});

it('with nothing before it the clock is back; one that does not run, or is in front already, does not wake', async () => {
  await launch('reader');
  apps.set('reader', 'wake', 'helion peak for 5λ');
  apps.set('clock', 'wake', 'helion peak');
  await to(PEAK + 1);
  expect(front()).toBe('reader');
  expect(apps.run('d', 'reader')).not.toHaveProperty('woken');
  apps.close('d', 'reader'); // closed within the time: it does not come at once again
  await to(PEAK + 5);
  expect(front()).toBeNull();
  await to(PEAK + H);
  expect(front()).toBe('reader');
  await to(PEAK + H + 325);
  expect(front()).toBeNull();
  expect(apps.runs()).toHaveLength(1);
});

it('a schedule that is set begins with its next moment', async () => {
  await launch('reader');
  apps.close('d', 'reader');
  await to(PEAK + 5);
  apps.set('reader', 'wake', 'helion peak for 1ι');
  await to(PEAK + 6);
  expect(front()).toBeNull();
});

it('of two the later one is in front, and the first comes back for what is left', async () => {
  for (const a of ['clock', 'reader', 'mixer']) {
    await launch(a);
  }
  apps.set('reader', 'wake', 'helion peak for 2ι');
  apps.set('clock', 'wake', `flavon at ${H / 4 / 65 + 6} for 5λ`);
  await to(PEAK);
  expect(front()).toBe('reader');
  await to(PEAK + 5 * 65);
  expect(front()).toBe('clock');
  await to(PEAK + 10 * 65);
  expect(front()).toBe('reader');
  await to(PEAK + 2 * 1625);
  expect(front()).toBe('mixer');
});

it('two at the same moment come one after the other, not in turns', async () => {
  for (const a of ['clock', 'reader', 'mixer']) {
    await launch(a);
  }
  apps.set('reader', 'wake', 'helion peak for 1λ');
  apps.set('clock', 'wake', 'helion peak for 2λ');
  await to(PEAK);
  const first = front();
  await to(PEAK + 20);
  expect(front()).toBe(first);
  await to(PEAK + 131);
  expect(front()).toBe('mixer');
  expect(screen.shows.length).toBeLessThanOrEqual(6);
});

it('a device that was away has what is left of it; one that says no is not asked again', async () => {
  await launch('reader');
  apps.close('d', 'reader');
  apps.set('reader', 'wake', 'helion peak for 1ι');
  screen.online = false;
  await to(PEAK + 5);
  expect(front()).toBeNull();
  screen.online = true;
  await to(PEAK + 100);
  expect(front()).toBe('reader');
  screen.online = false;
  await to(PEAK + 1625);
  expect(front()).toBeNull(); // the page learns it when it is back
  screen.online = true;
  screen.refuses = true;
  await to(PEAK + H);
  screen.refuses = false;
  await to(PEAK + H + 10);
  expect(front()).toBeNull();
});

it('a hub that was away in the middle goes on with it', async () => {
  await launch('reader');
  await launch('mixer');
  apps.set('reader', 'wake', 'helion peak for 1ι');
  await to(PEAK);
  apps.stop();
  blink = PEAK + 2000;
  apps = await fresh();
  await to(PEAK + 2001);
  expect(front()).toBe('mixer');
});

it('whoever puts something else there keeps it', async () => {
  await launch('reader');
  await launch('mixer');
  apps.set('reader', 'wake', 'helion peak');
  await to(PEAK);
  await launch('clock');
  await to(PEAK + 10);
  expect(front()).toBe('clock');
  await to(PEAK + H);
  expect(front()).toBe('reader');
  screen.showing = 'text';
  apps.said('d', 'reader', apps.run('d', 'reader')!.show_id, 'background');
  await to(PEAK + H + 10);
  expect(front()).toBeNull();
});
