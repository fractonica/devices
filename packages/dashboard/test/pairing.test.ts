// The PAIR panel of the Devices page (src/pages/devices/pair.tsx, state/pairing.ts; design watch-w1): the code's
// modules become one path that covers exactly them, the picture is drawn in tokens with the standard's quiet zone, and
// whoever took the code is told by the hub's clock: a new device, one that pairs again, never one from before.

import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { type ClientView, qrEncode } from '@fractonica/protocol/client';

import { PAIR_TTL_S, pageLink, pairedSince, qrPath } from '../src/state/pairing.ts';

vi.mock('../src/time/hooks.ts', () => ({ useFractonica: () => null, useCoreError: () => null, useNowFor: () => null, useReading: () => null }));
vi.mock('../src/shell/mode.ts', () => ({ useMode: () => ({ mode: 'pure', earth: false, setMode: () => {}, toggle: () => {} }) }));
vi.mock('@tanstack/react-router', async () => {
  const react = await import('react');
  return { Link: ({ children, params }: { children?: ReactNode; params?: { id: string } }) => react.createElement('a', { href: `#${params?.id}` }, children) };
});
vi.mock('../src/pages/devices/pair.css', () => ({}));

const LINK = 'fractonica://pair?hub=http%3A%2F%2Fhub.test%3A7424&code=K7QF-2M9X';
let page: typeof import('../src/pages/devices/pair.tsx');
beforeAll(async () => {
  (globalThis as { location?: unknown }).location ??= { protocol: 'http:', host: '127.0.0.1:7420', search: '' };
  page = await import('../src/pages/devices/pair.tsx');
});

describe('the picture', () => {
  it('has every dark module once and no light one', () => {
    const code = qrEncode(LINK)!;
    const hit = new Map<string, number>();
    const d = qrPath(code);
    const runs = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)];
    expect(runs.map((r) => r[0]).join('')).toBe(d);
    for (const [, x, y, w, back] of runs) {
      expect(back).toBe(w);
      for (let i = 0; i < Number(w); i++) {
        const k = `${Number(x) + i},${y}`;
        hit.set(k, (hit.get(k) ?? 0) + 1);
      }
    }
    for (let y = 0; y < code.size; y++) {
      for (let x = 0; x < code.size; x++) {
        expect(hit.get(`${x},${y}`) ?? 0, `${x},${y}`).toBe(code.dark(x, y) ? 1 : 0);
      }
    }
  });

  it('is said by a name, stands on clear ground, and does not say the code twice', () => {
    const html = renderToString(createElement(page.PairingQr, { link: LINK }));
    const { size } = qrEncode(LINK)!;
    expect(html).toContain(`viewBox="-4 -4 ${size + 8} ${size + 8}"`);
    expect(html).toContain('role="img"');
    expect(html).not.toContain('K7QF');
    expect(html).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    expect(renderToString(createElement(page.PairingQr, { link: 'x'.repeat(3000) }))).toBe('');
  });
});

describe('who took the code', () => {
  const T = 1_797_000_000;
  const client = (id: string, o: Partial<ClientView> = {}): ClientView => ({ id, name: id, kind: 'device', platform: null, scopes: ['read', 'node'], kinds: ['*'], created: T - 9000, lastSeen: T, ...o });
  const expires = T + PAIR_TTL_S;

  it('the one that paired since it was made, new or again', () => {
    expect(pairedSince([], expires)).toBeNull();
    expect(pairedSince([client('c_old'), client('c_before', { paired: T - 1 })], expires)).toBeNull(); // seen just now is not paired just now
    expect(pairedSince([client('c_before', { paired: T - 1 }), client('c_again', { paired: T + 5 })], expires)?.id).toBe('c_again');
    expect(pairedSince([client('c_a', { paired: T + 5 }), client('c_b', { paired: T + 9 })], expires)?.id).toBe('c_b');
    expect(pairedSince([client('c_gone', { paired: T + 5, revoked: T + 6 })], expires)).toBeNull();
  });

  it('is named, with its board once it is one', () => {
    const say = (c: ClientView) => renderToString(createElement(page.Paired, { client: c })).replace(/<!-- -->/g, '');
    expect(say(client('Phone'))).toContain('Phone is paired. It joins the fleet when its app is open.');
    expect(say(client('Phone', { node: { device_id: '02aa', alias: 'phone', addr: 3 } }))).toContain('<a href="#phone">Phone</a> is paired.');
    expect(say(client('Notes', { scopes: ['read', 'write'] }))).not.toContain('fleet');
  });
});

describe('a browser', () => {
  const PAGE = 'http://hub.local:7424/device#code=K7QF-2M9X';
  const made = { code: 'K7QF-2M9X', expires: 1_797_000_600, link: LINK, url: 'http://192.0.2.7:7424', page: PAGE, page_addr: 'http://192.0.2.7:7424/device#code=K7QF-2M9X' };

  it('gets its name with the code, where no server sees either', () => {
    expect(pageLink(PAGE, '')).toBe(PAGE);
    expect(pageLink(PAGE, '  Kitchen wall ')).toBe(`${PAGE}&name=Kitchen%20wall`);
    expect(pageLink(`${PAGE}&name=Hall`, 'Kitchen')).toBe(`${PAGE}&name=Kitchen`);
    expect(new URL(pageLink(PAGE, 'a&b#c')).search).toBe('');
  });

  it('is offered an address any camera opens, and is said to be no reader of the records', () => {
    const html = renderToString(createElement(page.PairBrowser, { made, page: PAGE })).replace(/<!-- -->/g, '');
    expect(html).toContain(`href="${PAGE}"`);
    expect(html).toContain('http://hub.local:7424/device<');
    expect(html).toContain('It cannot read the records');
    expect(html).toContain('By number'.toUpperCase());
    const byName = renderToString(createElement(page.PairBrowser, { made: { ...made, page_addr: undefined }, page: PAGE }));
    expect(byName).not.toContain('By number'.toUpperCase());
  });

  it('that paired says it joins with its page', () => {
    const c = { id: 'c_1', name: 'Kitchen', kind: 'browser', platform: null, scopes: ['node'], kinds: ['*'], created: 1, lastSeen: 1 } as ClientView;
    expect(renderToString(createElement(page.Paired, { client: c })).replace(/<!-- -->/g, '')).toContain('Kitchen is paired. It joins the fleet when its page is open.');
  });
});
