// The device page's parts that need no browser (design web-device-w1 stage A): sound brought to the machine's rate over
// the seams of its blocks, what the browser calls itself, and the page's own rules (its colours and fonts are the
// hub's tokens; nothing foreign is loaded or run). The page itself: tools/device-page-check.ts.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import { fit, jpegQuality } from '../src/eye.ts';
import { Down } from '../src/mic.ts';
import { Resampler } from '../src/sound.ts';
import { type HubInfo, secureAddresses, trusted } from '../src/way.ts';
import { axis, fmt } from '../src/widget/scale.ts';
import { secureHost, whatRuns } from '../src/what-runs.ts';

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

describe('sound at another rate', () => {
  const sine = (hz: number, rate: number, n: number) => Int16Array.from({ length: n }, (_, i) => Math.round(20000 * Math.sin((2 * Math.PI * hz * i) / rate)));

  it.each([
    [16000, 48000],
    [44100, 48000],
    [48000, 44100],
    [8000, 48000],
  ])('%i to %i: the same sine, whatever its blocks', (from, to) => {
    const pcm = sine(440, from, from / 2);
    const re = new Resampler(from, to);
    const out: number[] = [];
    for (let i = 0; i < pcm.length; ) {
      const n = [1, 160, 320, 777][i % 4]!;
      out.push(...re.next(pcm.subarray(i, i + n)));
      i += n;
    }
    expect(Math.abs(out.length - to / 2)).toBeLessThan(10);
    // Its own first two samples are the silence before it: compare against the sine from there.
    const delay = 2 * (to / from);
    let worst = 0;
    for (let i = Math.ceil(delay) + 8; i < out.length; i++) {
      worst = Math.max(worst, Math.abs(out[i]! - (20000 / 32768) * Math.sin((2 * Math.PI * 440 * (i - delay)) / to)));
    }
    expect(worst).toBeLessThan(0.01);
  });
});

describe('the microphone at the rate asked for', () => {
  const heard = (hz: number, rate: number, n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
  const down = (from: number, to: number, x: Float32Array): number[] => {
    const d = new Down(from, to);
    const out: number[] = [];
    for (let i = 0; i < x.length; ) {
      const n = [1024, 1, 128, 777][i % 4]!;
      out.push(...d.next(x.subarray(i, i + n)));
      i += n;
    }
    return out;
  };
  const loud = (x: number[]) => Math.sqrt(x.reduce((s, v) => s + (v / 32767) ** 2, 0) / x.length);

  it.each([
    [48_000, 16_000],
    [44_100, 16_000],
    [48_000, 44_100],
    [48_000, 48_000],
    [48_000, 8000],
  ])('%i to %i: what fits stays as it is, what does not is gone', (from, to) => {
    const low = down(from, to, heard(440, from, from / 2));
    expect(Math.abs(low.length - to / 2)).toBeLessThan(40);
    expect(loud(low.slice(200, -200))).toBeCloseTo(0.5 / Math.SQRT2, 2);
    // The same tone all through: no click where two pieces met.
    const step = 2 * Math.cos((2 * Math.PI * 440) / to);
    let worst = 0;
    for (let i = 201; i < low.length - 200; i++) {
      worst = Math.max(worst, Math.abs(low[i + 1]! + low[i - 1]! - step * low[i]!));
    }
    expect(worst / 32767).toBeLessThan(0.002);
    if (to < from / 2) {
      const high = down(from, to, heard(to * 0.72, from, from / 2)); // it would come back as a tone of 0.28 of the rate
      expect(20 * Math.log10(loud(high.slice(200, -200)) / (0.5 / Math.SQRT2))).toBeLessThan(-40);
    }
  });
});

describe('a picture', () => {
  it('is as large as asked for, turned or not, and never larger than the camera gives', () => {
    const hd = { width: 1280, height: 720 };
    expect(fit(1920, 1080, hd)).toEqual({ width: 1280, height: 720 });
    expect(fit(1080, 1920, hd)).toEqual({ width: 720, height: 1280 });
    expect(fit(1280, 960, hd)).toEqual({ width: 960, height: 720 });
    expect(fit(640, 480, hd)).toEqual({ width: 640, height: 480 });
    expect(fit(1919, 1079, { width: 800, height: 600 })).toEqual({ width: 800, height: 450 });
    expect([4, 12, 63].map((q) => Math.round(jpegQuality(q) * 100))).toEqual([94, 83, 30]);
  });
});

describe('a chart\'s numbers', () => {
  it('stand at even places that hold every value', () => {
    expect(axis([20.1, 22.4])).toEqual({ lo: 20, hi: 23, ticks: [20, 21, 22, 23] });
    expect(axis([12, 7, 15, 3], { zero: true })).toEqual({ lo: 0, hi: 15, ticks: [0, 5, 10, 15] });
    expect(axis([3, 5, -2, 6], { zero: true })).toEqual({ lo: -2, hi: 6, ticks: [-2, 0, 2, 4, 6] });
    expect(axis([0.1, 0.3], { min: 0, max: 0.35 })).toEqual({ lo: 0, hi: 0.35, ticks: [0, 0.1, 0.2, 0.3] }); // kept as asked for
    for (const v of [[5], [0], [-3, -3], [], [1e9, 1e9 + 1], [1e-7, 3e-7]]) {
      const a = axis(v, { zero: v.length < 2 });
      expect(a.lo, String(v)).toBeLessThan(a.hi);
      expect(a.ticks.length, String(v)).toBeGreaterThan(1);
      expect(a.ticks.length, String(v)).toBeLessThan(12);
      expect(v.every((x) => x >= a.lo && x <= a.hi), String(v)).toBe(true);
    }
  });
  it('are written with the digits they have', () => {
    expect([0.1 + 0.2, 4080, 12_500, -2.5, 1e6, 0].map(fmt)).toEqual(['0.3', '4080', '12,500', '-2.5', '1,000,000', '0']);
  });
});

describe('the secure page\'s address', () => {
  it('is the one this device finds, and one the certificate is for where there is a choice', () => {
    const names = ['desk.local', '192.0.2.7'];
    const [ipad, mac, android] = [{ ios: true, name: 'iPad' }, { ios: false, name: 'Mac' }, { ios: false, name: 'Android tablet' }];
    expect(secureHost('192.0.2.7', names, ipad)).toBe('desk.local');
    expect(secureHost('192.0.2.7', names, mac)).toBe('192.0.2.7');
    expect(secureHost('192.0.2.8', names, mac)).toBe('desk.local'); // the hub's address changed since
    expect(secureHost('192.0.2.8', names, android)).toBe('192.0.2.8'); // it may not find a .local name
    expect(secureHost('10.0.0.1', ['10.0.0.1'], ipad)).toBe('10.0.0.1');
  });
});

describe('the way to the secure page', () => {
  const https = { port: 7425, names: ['desk.local', '192.0.2.7'] };
  const [byName, byNumber] = ['https://desk.local:7425', 'https://192.0.2.7:7425'];

  it('is by name for a device that finds names, by the address it came by for another, and where it was before', () => {
    const [ipad, mac, android] = [{ ios: true, name: 'iPad' }, { ios: false, name: 'Mac' }, { ios: false, name: 'Android phone' }];
    expect(secureAddresses('192.0.2.7', https, ipad)).toEqual([byName, byNumber]);
    expect(secureAddresses('192.0.2.7', https, mac)).toEqual([byName, byNumber]);
    expect(secureAddresses('192.0.2.7', https, android)).toEqual([byNumber, byName]);
    expect(secureAddresses('192.0.2.99', https, android)).toEqual([byName, byNumber]); // the hub's address changed: the certificate is not for this one
    expect(secureAddresses('192.0.2.7', https, ipad, byNumber)).toEqual([byNumber, byName]);
    expect(secureAddresses('192.0.2.7', https, ipad, 'https://gone.local:7425')).toEqual([byName, byNumber]);
  });

  it('is the best address that answers as this hub; none is waited for long', async () => {
    vi.useFakeTimers();
    try {
      const hub = (id: string): HubInfo => ({ https: null, id });
      /** After so many ms: the hub that answers there, or nobody. */
      const ways = (w: Record<string, [number, string | null]>) =>
        trusted([byName, byNumber], 'h1', (base) => new Promise((ok, no) => setTimeout(() => (w[base]![1] ? ok(hub(w[base]![1]!)) : no(new TypeError('Failed to fetch'))), w[base]![0])));
      const after = async (p: Promise<string | null>) => {
        const t0 = Date.now();
        let end = -1;
        const v = p.then((x) => ((end = Date.now() - t0), x));
        await vi.advanceTimersByTimeAsync(5000);
        return [await v, end];
      };
      expect(await after(ways({ [byName]: [20, 'h1'], [byNumber]: [5000, 'h1'] }))).toEqual([byName, 20]);
      expect(await after(ways({ [byName]: [100, 'h1'], [byNumber]: [10, 'h1'] }))).toEqual([byName, 100]); // the better one gets a moment more
      expect(await after(ways({ [byName]: [9000, 'h1'], [byNumber]: [10, 'h1'] }))).toEqual([byNumber, 410]);
      expect(await after(ways({ [byName]: [15, null], [byNumber]: [30, null] }))).toEqual([null, 30]); // trusted nowhere: said at once
      expect(await after(ways({ [byName]: [15, 'another'], [byNumber]: [30, 'h1'] }))).toEqual([byNumber, 30]);
      expect(await after(ways({ [byName]: [9000, 'h1'], [byNumber]: [9000, 'h1'] }))).toEqual([null, 1500]);
      expect(await after(trusted([], 'h1'))).toEqual([null, 0]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('what the page runs on', () => {
  it('is said as a person would', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
    expect(whatRuns(mac, 0)).toEqual({ name: 'Mac', platform: 'Safari on Mac', sleeps: false, ios: false });
    expect(whatRuns(mac, 5)).toEqual({ name: 'iPad', platform: 'Safari on iPad', sleeps: true, ios: true });
    expect(whatRuns('Mozilla/5.0 (Linux; Android 14; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36', 5)).toEqual({ name: 'Android tablet', platform: 'Chrome on Android tablet', sleeps: true, ios: false });
    expect(whatRuns('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1', 5).platform).toBe('Chrome on iPhone');
    expect(whatRuns('', 0)).toEqual({ name: 'Browser', platform: 'A browser on Browser', sleeps: false, ios: false });
  });
});

describe('the page\'s own rules', () => {
  const css = readFileSync(at('src/page.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const html = readFileSync(at('index.html'), 'utf8');
  const code = readdirSync(at('src')).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(at(`src/${f}`), 'utf8')] as const);

  it('colours and fonts are the hub\'s tokens, nothing is bold, nothing pulses', () => {
    expect(css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) ?? []).toEqual([]);
    for (const [, family] of css.matchAll(/font-family:\s*([^;]+);/g)) {
      expect(family).toMatch(/^var\(--(font-reading|font-caps|mono)\)$/);
    }
    expect(css).not.toMatch(/font-weight:\s*(bold|[6-9]00)|@keyframes|\banimation\b/);
  });

  it('asks nothing of anybody but the hub', () => {
    for (const [f, text] of [...code, ['index.html', html] as const]) {
      expect(text.replace(/\/\/ .*$/gm, '').match(/https?:\/\/(?!www\.w3\.org)[a-z0-9.-]+/gi) ?? [], f).toEqual([]);
    }
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
  });
});
