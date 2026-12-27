// The apps of the page and its screen (design device-apps-d1 D2), with a hub that says what the test wants. A phone's web
// view forgets what it showed: it asks the hub at the moment in which another app is launched.
import { afterEach, expect, it, vi } from 'vitest';

import { type InstrumentPort, screen, type Show } from '@fractonica/node';
import type { AppsNow } from '@fractonica/protocol/device-apps';

import { createApps } from '../src/apps/runtime.ts';

afterEach(() => void vi.unstubAllGlobals());
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('an app that is on its way is not pushed aside by the one the hub had in front before', async () => {
  vi.stubGlobal('document', { createElement: () => ({ dataset: {}, style: {}, append: () => undefined, remove: () => undefined, setAttribute: () => undefined }) });
  const app = (name: string, state: 'coming' | 'front' | 'background', show_id: number) => ({ app: name, kind: name, title: name, set: {}, settings: 'x', state, show_id });
  let now: Omit<AppsNow, 'rev'> = { apps: [app('slide-show', 'front', 1), app('mixer', 'coming', 2)], parts: [], known: ['slide-show', 'mixer'], inbox: [] };
  let version = 1;
  const seen: string[] = [];
  let ready: () => void = () => undefined;
  const core = new Promise<never>((r) => (ready = () => r({} as never)));
  const store = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  const module = () => ({ launch: () => undefined, close: () => undefined, shutdown: () => undefined });
  const apps = createApps({
    modules: { 'slide-show': module, mixer: module },
    core,
    screen: () => scr,
    store,
    async fetch(path, init) {
      const q = new URL(path, 'http://x').searchParams;
      while (path.includes('/apps?') && q.get('wait') !== '0' && q.get('rev') === String(version)) {
        await pause(5);
        if (init?.signal?.aborted) {
          throw new Error('aborted');
        }
      }
      return new Response(JSON.stringify({ ...now, rev: String(version) }));
    },
  });
  const scr = screen({
    width: 1,
    height: 1,
    show: async (s: Show) => {
      if (s.what === 'app') {
        await apps.piece(s.app, s.id);
      }
      seen.push(s.what === 'app' ? s.app : s.what);
    },
    left: (a) => apps.left(a),
  });
  scr.attach!({ name: 'screen', event: () => undefined, changed: () => undefined, fetch: async () => new Response(JSON.stringify({ what: 'app', app: 'mixer', name: 'mixer' })) } as unknown as InstrumentPort);

  // The command is first; while the clock loads the page hears what the hub has in front.
  const launched = scr.command!('show', { what: 'page', text: 'mixer', show_id: 2 });
  await pause(20);
  apps.begin();
  await pause(40);
  ready();
  await launched;
  await pause(40);
  expect(scr.front?.app).toBe('mixer');
  now = { ...now, apps: [app('slide-show', 'background', 1), app('mixer', 'front', 2)] };
  version++;
  await pause(80);
  expect(scr.front).toEqual({ app: 'mixer', id: 2 });
  expect(seen).toEqual(['mixer']);
  apps.forget();
});
