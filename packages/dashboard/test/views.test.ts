// The views (src/views, pages/view.tsx, pages/wall.tsx; design phone-p1 D8-D10, D12) as the server draws them: a view's
// words and buttons before anything came, the plain view of an instrument that has none of its own, the wall, a window's
// page, the microphone's page; and nothing Earth in pure mode. Streams and windows themselves: kept-stream.test.ts and
// a real browser on a scratch hub.

import { QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCore } from '@fractonica/time';

const h = vi.hoisted(() => ({ core: null as unknown, mode: 'pure' as 'pure' | 'earth', params: {} as Record<string, string> }));
vi.mock('../src/time/hooks.ts', () => ({
  useFractonica: () => h.core,
  useCoreError: () => null,
  useNowFor: (core: { frc: { now(): bigint } } | null) => (core ? core.frc.now() : null),
  useReading: () => null,
}));
vi.mock('../src/shell/mode.ts', () => ({ useMode: () => ({ mode: h.mode, earth: h.mode === 'earth', setMode: () => {}, toggle: () => {} }) }));
vi.mock('@tanstack/react-router', async () => {
  const react = await import('react');
  return {
    Link: ({ children, to }: { children?: ReactNode; to: string }) => react.createElement('a', { href: `#${to}` }, children),
    useParams: () => h.params,
    useNavigate: () => () => {},
    useSearch: () => ({}),
  };
});
for (const css of ['../src/views/views.css', '../src/pages/wall.css', '../src/pages/device.css', '../src/pages/device/panels/camera/camera.css']) {
  vi.doMock(css, () => ({}));
}
// a view's own host element is made in the page: here there is none
vi.mock('../src/views/on-top.tsx', () => ({ OnTop: ({ children }: { children: (b: ReactNode) => ReactNode }) => children(null) }));

let runtime: typeof import('../src/runtime.ts');
let view: typeof import('../src/pages/view.tsx');
let wall: typeof import('../src/pages/wall.tsx');
let walls: typeof import('../src/views/walls.ts');
let lens: typeof import('../src/pages/device/page-lens.tsx');
let plain: typeof import('../src/views/plain.tsx');

beforeAll(async () => {
  (globalThis as { location?: unknown }).location ??= { protocol: 'http:', host: '127.0.0.1:7420', search: '', pathname: '/' };
  h.core = await loadCore();
  runtime = await import('../src/runtime.ts');
  view = await import('../src/pages/view.tsx');
  wall = await import('../src/pages/wall.tsx');
  walls = await import('../src/views/walls.ts');
  lens = await import('../src/pages/device/page-lens.tsx');
  plain = await import('../src/views/plain.tsx');
});

const EARTH = /⊕|\d{1,2}:\d{2}:\d{2}|\d{4}-\d{2}-\d{2}T|\b\d+\s?(h|min|s|ms|Hz|kHz|mV|dBm|dBFS)\b|%/;
const ID = '02cafe000004';
const PHONE = {
  device_id: ID,
  addr: 4,
  alias: 'iphone',
  alias_rev: 1,
  net: 1,
  board: null,
  profile: null,
  chip: null,
  tags: ['app'],
  role: 'node',
  fw_id: null,
  provisioned: true,
  last_seen: '2026-12-22T18:13:05.849Z',
  last_epoch: 1,
  created_at: '2026-12-22T18:13:04.942Z',
  presence: 'online',
  live: null,
  provision: null,
  router: {
    presence: 'online',
    links: ['tcp'],
    udp_ms_ago: 700,
    udp_blocked: false,
    epoch: 1,
    addr: 4,
    fw_id_prefix: '3f2a9c01b2d40011',
    ota_state: 'valid',
    hello_caps: 1,
    hb_interval_ms: 1000,
    last_rx_ms_ago: 24,
    clock: { offset_us: 0, uncertainty_us: 1500, skew_ppm: 0, rtt_us: 3000, at_us: 1, samples: 8 },
    heartbeat: { uptime_s: 31, rssi_ap: -52, tx_fail: 0, rx_drop: 0, free_heap_kb: 200, vbat_mv: 0 },
    properties: {
      'battery.mv': 4012,
      'mic.access': 'open',
      'motion.names': 'ax ay roll pitch',
      'motion.quantities': ['acceleration', 'acceleration', 'angle', 'angle'],
      'motion.values': [-9812, 40, 90_100, -2_147_483_648],
      'motion.access': 'open',
      'compass.names': 'heading',
      'compass.quantities': ['angle'],
      'compass.values': [271_000],
      'compass.access': 'off',
      'place.names': 'lat lon',
      'place.quantities': ['position', 'position'],
      'place.access': 'open',
    },
    instances: [
      { name: 'battery', port: 1, cap_id: 13, cap: 'fr.battery' },
      { name: 'back', port: 2, cap_id: 11, cap: 'fr.camera' },
      { name: 'front', port: 3, cap_id: 11, cap: 'fr.camera' },
      { name: 'mic', port: 4, cap_id: 12, cap: 'fr.audio_in' },
      { name: 'motion', port: 5, cap_id: 22, cap: 'fr.sensor' },
      { name: 'compass', port: 6, cap_id: 22, cap: 'fr.sensor' },
      { name: 'place', port: 7, cap_id: 22, cap: 'fr.sensor' },
    ],
    gw: null,
    gateway: null,
  },
};
const draw = (c: Parameters<typeof createElement>[0]) => renderToString(createElement(QueryClientProvider, { client: runtime.queryClient }, createElement(c)));
/** Each button's words, tags dropped. */
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').trim());

beforeEach(() => {
  h.mode = 'pure';
  runtime.queryClient.clear();
  for (const device of ['iphone', `id:${ID}`]) {
    runtime.queryClient.setQueryData(['device_get', { device }], PHONE);
  }
  runtime.queryClient.setQueryData(['device_list', {}], { devices: [PHONE], count: 1, truncated: false });
});

describe('a view in a window', () => {
  const page = (instance: string, id = 'iphone') => {
    h.params = { id, instance };
    return draw(view.ViewPage);
  };

  it('a camera: its picture, PHOTO, RECORD and the other camera, and no rail around it', () => {
    const html = page('back');
    expect(html).toContain('aria-label="iphone back"');
    expect(html).toContain('<canvas');
    expect(buttons(html)).toEqual(expect.arrayContaining(['PHOTO', 'RECORD', 'FRONT']));
    expect(html).not.toMatch(/data-live=""/); // nothing came yet
    expect(html).not.toContain('class="sigil');
    expect(html).not.toMatch(EARTH);
  });

  it('a microphone: LISTEN and RECORD', () => {
    const html = page('mic');
    expect(html).toContain('the level of iphone mic');
    expect(buttons(html)).toEqual(expect.arrayContaining(['LISTEN', 'RECORD']));
    expect(html).not.toMatch(EARTH);
  });

  it('a sensor: a row a channel with the values it reports, a dial for an angle that has one, and no unit in pure mode', () => {
    const motion = page('motion');
    expect(motion).toContain('data-view="sensor"');
    expect([...motion.matchAll(/data-channel="(\w+)"/g)].map((m) => m[1])).toEqual(['ax', 'ay', 'roll', 'pitch']);
    expect(motion).toContain('ACCELERATION');
    expect(motion).toContain('−9.81');
    expect(motion).toContain('a horizon');
    expect(motion).not.toContain('a compass');
    expect(motion).toContain('data-fresh');
    expect(motion).not.toMatch(/m\/s²|°/);
    expect(motion).not.toMatch(EARTH);
    expect(buttons(motion)).toEqual(expect.arrayContaining(['START', 'HOLD', 'RECORD']));
    expect(buttons(motion)).not.toContain('READ'); // it says its values by itself
    h.mode = 'earth';
    expect(page('motion')).toContain('m/s²');
  });

  it('a sensor that is off shows its last values as old ones; a quiet one shows none, and READ asks it', () => {
    const compass = page('compass');
    expect(compass).toContain('a compass');
    expect(compass).toContain('271.0');
    expect(compass).not.toContain('data-fresh');
    const place = page('place');
    expect(buttons(place)).not.toContain('READ'); // its traits are not here yet: nobody knows that it is quiet
    runtime.queryClient.setQueryData(['capability_list', { device: `id:${ID}` }], {
      device: { device_id: ID, alias: 'iphone', source: 'router', fw_id: null, instances: [{ name: 'place', port: 7, cap: 'fr.sensor', cap_id: 22, v: '1.0', traits: { max_hz: 1, quiet: true } }] },
    });
    const quiet = page('place');
    expect(buttons(quiet)).toContain('READ');
    expect(quiet).not.toContain('data-fresh');
    expect(quiet).not.toMatch(EARTH);
  });

  it('anything else: its readings in the catalog’s words, live by the device’s presence', () => {
    const html = page('battery');
    expect(html).toContain('data-view="plain"');
    expect(html).toContain('data-property="battery.mv"');
    expect(html).toMatch(/data-live=""/);
    expect(html).toContain('LIVE');
    expect(html).not.toMatch(EARTH);
    h.mode = 'earth';
    expect(page('battery')).toContain('⊕');
  });

  it('an instrument that is not there names those that are; an unknown device is asked for', () => {
    expect(page('nose')).toContain('It has battery, back, front, mic, motion, compass, place.');
    expect(page('back', 'nobody')).toContain('OPENING');
  });
});

describe('what a plain view says of its device', () => {
  it('is live only while the device is there', () => {
    expect(plain.presenceWords('online', true)).toMatchObject({ word: 'live', bead: 'online' });
    expect(plain.presenceWords('offline', true)).toMatchObject({ word: 'not connected', bead: 'offline', since: true });
    expect(plain.presenceWords('offline', false).word).toBe('offline');
    expect(plain.presenceWords('not_known', false)).toMatchObject({ word: 'the hub does not answer', since: false });
  });
});

describe('the wall', () => {
  it('empty, it asks for a device and its instruments', () => {
    const html = draw(wall.WallPage);
    expect(html).toContain('NOTHING ON THIS WALL YET');
    expect(buttons(html)).toEqual(['ARRANGE', 'BATTERY', 'BACK', 'FRONT', 'MIC', 'MOTION', 'COMPASS', 'PLACE']);
  });

  it('draws each view with a button for its window; another wall by its name', () => {
    walls.putOnWall([
      { device: ID, alias: 'iphone', instance: 'back' },
      { device: ID, alias: 'iphone', instance: 'battery', wide: true },
    ]);
    const html = draw(wall.WallPage);
    expect(html).toContain('2 VIEWS');
    expect(html.match(/ data-tile="/g)).toHaveLength(2);
    expect(html).toMatch(/data-wide="" data-tile="iphone\/battery"/);
    expect(buttons(html).filter((b) => b === 'WINDOW')).toHaveLength(2);
    expect(html).not.toMatch(EARTH);
    // the same view twice is one view
    walls.putOnWall([{ device: ID, alias: 'iphone', instance: 'back' }]);
    expect(draw(wall.WallPage)).toContain('2 VIEWS');
  });
});

describe('the microphone’s page', () => {
  it('opens no microphone by itself: START is its one lumen action, over the readings and WINDOW', () => {
    h.params = { id: 'iphone', instance: 'mic' };
    const html = draw(lens.DeviceLensPage);
    expect(html).toContain('NOT STARTED');
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
    expect(html).toMatch(/data-variant="primary"[^>]*data-action="start"|data-action="start"[^>]*data-variant="primary"/);
    expect(buttons(html)).toEqual(expect.arrayContaining(['WINDOW', 'ON THE WALL', 'START']));
    expect(html).toContain('READINGS');
    expect(html).not.toMatch(EARTH);
  });
});
