// The apps of a device's screen in a real browser (designs device-apps-d1, d2): a private hub, a page that is a device in a
// headless Chrome, Slide Show with a folder of 308 made-up pictures (or yours: --photos <folder>), a Reader with a file of
// quotes, the Clock, and the Mixer that shows them. Launched, put away and ended from the hub; what is there as the time
// has it; what is set changes it at once; the hub gone and the page loaded anew.
// No board, no lab hub.
//
//   (cd packages/device-page && node node_modules/vite/bin/vite.js build --outDir <builds>/device-page)
//   (cd packages/dashboard && node node_modules/vite/bin/vite.js build --outDir <builds>/dashboard)    # for --dash
//   node --conditions=@fractonica/source tools/apps-check.ts [--shots <folder>] [--photos <folder>] [--size 390x844] [--dash] [--built <builds>]
//
// Without --built it takes the dist of both packages, which a hub that runs from this checkout serves too: a build there
// is seen by its devices at once. --dash also tries and photographs the hub's pages for them, --dash-only little else. The page's clock is moved, not
// waited for: a phase of a Helion is long.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { type DeviceAppInfo, type DeviceAppRun, linesOf, mixAt } from '@fractonica/protocol';
import { loadCore, Unit } from '@fractonica/time';

import { FACE_ORDER } from '../packages/device-page/src/apps/faces.ts';
import { moments } from '../packages/device-page/src/apps/moment.ts';
import { startPrivateHub } from '../tests/sim/lib/private-hub.ts';
import { haveChrome, launchChrome } from './chrome.mjs';
import { grayJpeg } from './fake-camera.ts';

const opt = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const shots = opt('shots');
const [width, height] = (opt('size') ?? '390x844').split('x').map(Number) as [number, number];
if (!haveChrome()) {
  console.error('no Chrome on this machine (set CHROME=)');
  process.exit(2);
}
if (shots) {
  mkdirSync(shots, { recursive: true });
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T> | T, ms = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > end) {
      throw new Error(`waited ${ms / 1000} s for ${what}`);
    }
    await pause(40);
  }
}
const must = (ok: unknown, why: string): void => {
  if (!ok) {
    throw new Error(why);
  }
};

const work = mkdtempSync(join(tmpdir(), 'fr-apps-check-'));
let folder = opt('photos');
if (!folder) {
  folder = join(work, 'photos');
  mkdirSync(folder);
  for (let n = 1; n <= 308; n++) {
    writeFileSync(join(folder, `slide_${n}.jpg`), grayJpeg(480, 640, (x, y) => (((x >> 1) ^ (y >> 1)) * n) & 255));
  }
}
const core = await loadCore();
const { frc, cat } = core;
const time = moments(core);
const lines = linesOf('slide-show 1λ; clock 1μ');
/** The Mixer's turn at a moment, and when it is over. */
const turnAt = (t: bigint) => {
  const m = time.at(t);
  const x = mixAt(lines, m.nuclide, m.slot, m.blink);
  return { app: lines[x.line!]!.app, turn: x.turn, until: time.when(m, x.to)! };
};
const quotes = join(work, 'quotes.csv');
writeFileSync(quotes, 'quote,author\n' + Array.from({ length: 700 }, (_, i) => `"Text ${i + 1}: all that is gold does not glitter, not all those who wander are lost",Author ${i + 1}`).join('\n'));
const built = opt('built');
const hub = await startPrivateHub(built ? { env: { FR_WEB_DIST: resolve(built) } } : {});
await hub.api.ok('network_set', { ssid: 'lab-wifi' }); // without one a hub gives no address
const base = `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
const chrome = await launchChrome();
let bad = 0;
try {
  const { code } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] });
  const page = await chrome.open(`${base}/device#code=${code}&name=Kitchen`, { width, height, scale: 2 });
  const js = <T = unknown>(e: string) => page.evaluate(e) as Promise<T>;
  const shot = async (what: string) => (shots ? page.screenshot(join(shots, `${what}.png`)) : undefined);
  const run = async (app?: string): Promise<DeviceAppRun | undefined> => (await hub.api.ok<{ running: DeviceAppRun[] }>('device_app_list', {})).running.find((r) => !app || r.app === app);
  const act = (what: string, app = 'mixer') => hub.api.ok<DeviceAppRun>(`device_app_${what}`, { device: 'kitchen', app });
  const set = (app: string, name: string, value?: string) => hub.api.ok<DeviceAppInfo>('device_app_set', { app, name, ...(value === undefined ? {} : { value }) });
  const part = (name: string) => `a.querySelector('[data-name="${name}"]')`;
  const app = <T = string>(e: string) => js<T>(`(() => { const a = document.querySelector('.piece-app'); return a && (${e}); })()`);
  const check = async (what: string, f: () => Promise<unknown>): Promise<void> => {
    if (process.argv.includes('--dash-only') && !/^(launched without|a folder is set|another program|shut down|the hub's pages|the period and|an app’s page)/.test(what)) {
      return;
    }
    const t0 = performance.now();
    try {
      const said = await f();
      console.log(`ok    ${what}${typeof said === 'string' ? `: ${said}` : ''}  (${Math.round(performance.now() - t0)} ms)`);
    } catch (e) {
      bad++;
      console.log(`BAD   ${what}: ${(e as Error).message}`);
      await shot(`bad-${bad}`);
    }
  };
  /** The page's clock goes to a moment, and what is due there is drawn. */
  const goTo = async (t: bigint): Promise<void> => {
    const ms = Number((t - frc.fromUnixMs(Date.now())) / 1000n);
    await js(`(() => { window.realNow ??= Date.now.bind(Date); Date.now = () => window.realNow() + ${ms}; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await pause(900); // the fade
  };

  await until('the page to be a device', async () => (await hub.api.ok<{ presence: string }>('device_get', { device: 'kitchen' })).presence === 'online');
  await check('launched without a folder the Mixer gives all the time to the clock', async () => {
    must((await act('launch')).state === 'front', 'not in front');
    await until('the clock', async () => (await app('a.dataset.shows')) === 'clock');
    return until('why there is no photo', async () => ((await run())?.parts as { note?: string }[] | undefined)?.map((x) => x.note).find(Boolean));
  });
  await check('a folder is set: the photos come to the device', async () => {
    const a = await set('slide-show', 'folder', folder);
    must(a.content!.found > 300, `${a.content!.found} found`);
    await until('all of them', async () => ((await run())?.parts as { app: string; have?: number }[]).find((x) => x.app === 'slide-show')?.have === a.content!.found, 60_000);
    return `${a.content!.found} photos, ${a.content!.missing!.length} missing`;
  });

  const helion = cat.cycleAt(frc.now(), frc.unitLevel(Unit.HELION)!);
  const quarter = (helion.end! - helion.start!) / 4n;
  const own = time.at(helion.start!).slot + 1;
  await check('each phase of a Helion has its own photo', async () => {
    const seen: string[] = [];
    for (let q = 0; q < 4; q++) {
      await goTo(helion.start! + quarter * BigInt(q) + 1_000_000n);
      must((await app('a.dataset.shows')) === 'slide-show', `phase ${q}: ${await app('a.dataset.shows')}`);
      must((await app(`${part('slide-show')}.dataset.photo`)) === String(own + q), `phase ${q}: photo ${await app(`${part('slide-show')}.dataset.photo`)}`);
      seen.push(await app('a.querySelector("img").src'));
      await shot(`photo-${['start', 'peak', 'node', 'valley'][q]}`);
    }
    must(new Set(seen).size === 4, 'a photo is there twice');
    must((await app<number>('a.querySelectorAll("img").length')) === 1, 'old photos stay on the page');
    return `${own} to ${own + 3}`;
  });
  await check('and between, every face in its turn', async () => {
    const left = new Set<string>(FACE_ORDER);
    let t = helion.start!;
    while (left.size) {
      const s = turnAt(t);
      const face = FACE_ORDER[s.turn % FACE_ORDER.length]!;
      if (s.app === 'clock' && left.delete(face)) {
        await goTo(t + 300_000n);
        must((await app('a.dataset.shows')) === 'clock' && (await app(`${part('clock')}.dataset.face`)) === face, `${face}: ${await app('a.dataset.shows')}`);
        await shot(`face-${face}`);
      }
      t = s.until;
    }
  });
  await check('left to itself it changes on time', async () => {
    const t = turnAt(helion.start!).until;
    await goTo(t - 1_800_000n);
    must((await app('a.dataset.shows')) === 'slide-show', 'no photo before');
    await until('the clock', async () => (await app('a.dataset.shows')) === 'clock', 2500);
    await until('the photo', async () => (await app('a.dataset.shows')) === 'slide-show', 6000);
  });
  await check('another program is followed at once: quotes once at the peak, of every third Helion', async () => {
    const at = time.at(helion.start!);
    const made = await hub.api.ok<DeviceAppInfo>('device_app_make', { kind: 'reader', title: 'Quotes' });
    must((await set(made.app, 'source', quotes)).content!.found === 700, 'not all texts');
    await goTo(helion.start! + quarter + 1_000_000n);
    await set('mixer', 'program', `slide-show 1λ; clock 1μ; quotes 2ι once peak every 3 from ${(at.helion % 3) + 1}`);
    await until('a quote', () => app(`a.dataset.shows === 'quotes' && ${part('quotes')}.querySelector('.reader-text')`));
    const k = Number(await app(`${part('quotes')}.dataset.text`));
    must((k - 1) % 308 === at.slot + 1, `text ${k} in phase ${at.slot + 1}`);
    await pause(700);
    await shot('reader-in-mixer');
    await goTo(helion.start! + quarter * 2n + 1_000_000n);
    must((await app('a.dataset.shows')) === 'slide-show', 'the quote is there at the node');
    return `text ${k}`;
  });

  await check('another period: at the peak of a Helion alone, 77 photos, and the photo stays over the other phases', async () => {
    await set('mixer', 'program');
    must((await set('slide-show', 'period', 'helion peak')).content!.of === 77, 'not 77');
    const n = time.at(helion.start!).helion + 1;
    await until('the devices to have them', async () => ((await run())?.parts as { app: string; of?: number }[]).find((x) => x.app === 'slide-show')?.of === 77);
    const at = async (q: number) => {
      await goTo(helion.start! + quarter * BigInt(q) + 1_000_000n);
      return app(`${part('slide-show')}.dataset.photo`);
    };
    must((await at(0)) === String(n === 1 ? 77 : n - 1), `before the peak: ${await at(0)}`);
    for (const q of [1, 2, 3]) {
      must((await at(q)) === String(n), `phase ${q}: ${await at(q)}`);
    }
    // In the middle of a phase, inside a turn of its own: each sub-Helion.
    await set('slide-show', 'period', 'sub-helion in nuclide');
    const third = helion.start! + ((helion.end! - helion.start!) * 2n) / 9n;
    await goTo(third + 3_000_000n);
    await until('the third sub-Helion', async () => (await app(`${part('slide-show')}.dataset.photo`)) === String((n - 1) * 9 + 3) || !(await app(`${part('slide-show')}.dataset.photo`)));
    await set('slide-show', 'period');
    await until('all of them again', async () => ((await run())?.parts as { app: string; have?: number }[]).find((x) => x.app === 'slide-show')?.have === 308, 30_000);
    return `photo ${n}`;
  });
  await check('an app in the background wakes at its moment and goes again', async () => {
    await act('launch', 'quotes');
    await act('launch');
    await set('quotes', 'wake', 'flavon for 1μ');
    await until('it to wake', async () => (await run('quotes'))?.state === 'front' && app('a.dataset.name === "quotes"'), 25_000);
    await set('quotes', 'wake');
    await until('the Mixer to be back', async () => (await run('mixer'))?.state === 'front' && app('a.dataset.name === "mixer"'), 10_000);
    await act('shutdown', 'quotes');
  });
  await check('a Reader by itself: its look follows what is set, and every word fits', async () => {
    await act('launch', 'quotes');
    await until('a quote', () => app('a.dataset.kind === "reader" && a.querySelector(".reader-text")'));
    const css = (p: string) => app(`(() => { const x = [...a.querySelectorAll('.reader')].at(-1); return x && getComputedStyle(x).${p}; })()`);
    const px = parseFloat(await css('fontSize'));
    await set('quotes', 'color', '#ffcc00');
    await set('quotes', 'background', '#102030');
    await set('quotes', 'font', 'serif');
    await set('quotes', 'style', 'italic');
    await set('quotes', 'size', 'small');
    await until('its colour', async () => (await css('color')) === 'rgb(255, 204, 0)' && (await css('fontStyle')) === 'italic' && parseFloat(await css('fontSize')) < px);
    must(/Georgia/.test(await css('fontFamily')), await css('fontFamily'));
    await pause(900);
    await shot('reader-small');
    for (const name of ['size', 'font', 'style']) {
      await set('quotes', name);
    }
    await until('it to be large again', async () => parseFloat(await css('fontSize')) === px);
    await pause(900);
    await shot('reader');
    must((await app<number>('a.querySelectorAll(".reader").length')) === 1, 'old texts stay on the page');
    must(await app('(() => { const x = a.querySelector(".reader-all"); return x.offsetHeight <= innerHeight && x.scrollWidth <= x.clientWidth; })()'), 'it does not fit');
    return `${px.toFixed(0)} px`;
  });
  await check('a Clock by itself has the faces that are chosen; Slide Show by itself its photo', async () => {
    await set('clock', 'faces', 'flower');
    await act('launch', 'clock');
    await until('the flower', () => app('a.dataset.face === "flower"'));
    await set('clock', 'faces', 'reading');
    await until('the reading', () => app('a.dataset.face === "reading"'));
    await set('clock', 'faces');
    await act('launch', 'slide-show');
    await until('the photo', () => app('a.dataset.kind === "slide-show" && a.querySelector("img")'));
    for (const x of ['quotes', 'clock', 'slide-show']) {
      await act('shutdown', x);
    }
    await act('launch');
  });

  await check('closed it goes on in the background, launched it is back', async () => {
    must((await act('close')).state === 'background', 'not in the background');
    await until('the screen to be without it', async () => (await app('true')) === null, 1500);
    must((await act('launch')).state === 'front', 'not in front');
    await until('the photo', () => app('a.querySelector("img")'), 1500);
  });
  await check('a text for a second lies over it', async () => {
    await hub.api.ok('screen_show', { device: 'kitchen', what: 'text', value: 'Tea', for_s: 1 });
    must((await app('true')) === null, 'the text is not there');
    await until('it to be back', () => app('a.querySelector("img")'));
    must((await run())?.state === 'front', 'the hub thinks otherwise');
  });
  await check('the hub is gone and the page is loaded anew: the photos are there', async () => {
    await hub.halt();
    await page.send('Page.reload').catch(() => undefined);
    // Without a service worker (plain http) the page itself cannot come: only a page that is there goes on.
    await hub.start();
    await page.send('Page.navigate', { url: `${base}/device` });
    await until('the photo', () => app('a.querySelector("img")'));
    await until('the hub to know', async () => (await run())?.state === 'front' && (await run())?.there);
  });
  await check('shut down it is over, and the clock is there', async () => {
    must((await act('shutdown')).state === 'off', 'not off');
    await until('the clock', async () => (await hub.api.ok<{ router: { properties: Record<string, unknown> } }>('device_get', { device: 'kitchen' })).router.properties['screen.showing'] === 'clock');
    must((await run()) === undefined, 'it runs still');
  });
  const said = page.problems().filter((p) => !/Failed to load resource|WebSocket|ERR_CONNECTION/.test(p.text));
  if (said.length) {
    bad++;
    console.log(`BAD   the page's console: ${said.map((p) => p.text).join(' | ')}`);
  }

  if (process.argv.includes('--dash') || process.argv.includes('--dash-only')) {
    await act('launch');
    await set('mixer', 'program', 'slide-show 1λ; clock 1μ; quotes 2ι once peak valley every 3 from 2');
    for (const [w, h] of [[1280, 860], [390, 844]] as const) {
      const d = await chrome.open(`${hub.url}/#/apps`, { width: w, height: h, scale: w > 1000 ? 1 : 2 });
      const has = (sel: string) => d.evaluate(`!!document.querySelector(${JSON.stringify(sel)})`);
      const text = (sel: string) => d.evaluate<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
      const click = async (sel: string) => {
        await until(sel, () => has(sel));
        await d.evaluate(`document.querySelector(${JSON.stringify(sel)}).click()`);
      };
      const type = (sel: string, to: string) =>
        d.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(to)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      const get = async (name: string) => (await hub.api.ok<{ apps: DeviceAppInfo[] }>('device_app_list', {})).apps.find((x) => x.app === name);
      const shot = async (name: string) => {
        await pause(250);
        must(await d.evaluate('document.documentElement.scrollWidth <= innerWidth'), `${name} is wider than the screen`);
        if (shots) {
          await d.screenshot(join(shots, `dash-${name}-${w}.png`));
        }
      };
      await check(`the hub's pages at ${w}: icons, an app's page, a device's Apps`, async () => {
        await until('the icons', () => has('[data-tile=quotes]'));
        await shot('apps');
        await click('[data-tile=mixer]');
        await until('its page', () => has('[data-app-page=mixer] [data-row=on-kitchen]'));
        must(!(await has('[data-action=launch], [data-action=close], [data-action=shutdown]')), 'an app is launched on its own page');
        await shot('mixer');
        await click('[data-back=apps]');
        await click('[data-tile=slide-show]');
        await until('the Mixer that shows it', async () => /in Mixer/.test(await text('[data-app-page=slide-show] [data-row=on-kitchen]')));
        await click('[data-action=choose-folder]');
        await until('the folders', () => has('[data-row=up]'));
        await shot('choose');
        await click('[data-back=apps]');
        await click('[data-tile=quotes]');
        await until('its page', () => has('[data-app-page=quotes]'));
        await shot('reader');
        await click('[data-back=apps]');
        await click('[data-tile=mixer]');
        await click('[data-row=on-kitchen]');
        await until('what runs', () => has('[data-row=run-mixer]'));
        await until('its tab', () => has('.ui-subnav-item[href$="/devices/kitchen/apps"][aria-current=page]'));
        await shot('device');
        await click('[data-tile=clock]');
        await until('the clock', async () => (await run('clock'))?.state === 'front');
        await until('it to be said', () => has('[data-tile=clock][data-lit]'));
        must(await has('[data-row=run-mixer]') === ((await run('mixer')) !== undefined), 'the Mixer is not as the hub says');
        await click('[data-row=run-clock] [data-action=shutdown]');
        await until('it to be over', async () => !(await run('clock')) && !(await has('[data-row=run-clock]')));
        await act('launch', 'mixer');
      });
      await check(`the period and the wake schedule at ${w}`, async () => {
        const pick = (sel: string, to: string) =>
          d.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(i, ${JSON.stringify(to)}); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        await d.evaluate(`location.hash = '#/apps/slide-show'`);
        await until('308', () => has('[data-setting=period] [data-count="308"]'));
        for (const nth of [1, 3]) {
          await d.evaluate(`(() => { const t = document.querySelector('[data-setting=period] .apps-many > :nth-child(${nth})'); (t.querySelector('input, button') ?? t).click(); })()`); // ascent, descent
          await pause(60);
        }
        await until('154', () => has('[data-setting=period] [data-count="154"]'));
        await shot('period');
        await click('[data-action=period-save]');
        await until('it to be saved', async () => (await get('slide-show'))?.settings.period === 'helion peak valley' && !(await has('[data-action=period-save]')));
        await set('slide-show', 'period');
        await until('it to follow', () => has('[data-setting=period] [data-count="308"]'));
        await click('[data-action=wake-add]');
        await until('the line', () => has('[data-wake="0"] select'));
        await pick('[data-wake="0"] .apps-line-fields .ui-field:nth-child(2) select', 'at');
        await until('the numbers', () => has('[data-wake="0"] input[placeholder="35"]'));
        await type('[data-wake="0"] input[placeholder="35"]', '35');
        await pause(100);
        await d.evaluate('document.querySelector("#wake").scrollIntoView()');
        await shot('wake');
        await click('[data-action=wake-save]');
        await until('it to be saved', async () => (await get('slide-show'))?.settings.wake === 'helion peak at 35 for 1ι' && !(await has('[data-action=wake-save]')));
        await act('launch', 'slide-show');
        await act('launch');
        await d.evaluate(`location.hash = '#/devices/kitchen/apps'`);
        await until('when it wakes', () => has('[data-row=run-slide-show] [data-wakes]'));
        await shot('wakes');
        await set('slide-show', 'wake');
        await act('shutdown', 'slide-show');
      });
      if (w > 1000) {
        await check('an app’s page: the program is saved, a setting typed, an app made and removed', async () => {
          await d.evaluate(`location.hash = '#/apps/mixer'`);
          await click('[data-app-page=mixer] [data-action=line-add]');
          await until('the line', () => has('[data-line="3"]'));
          await type('[data-line="3"] .ui-span-count', '7');
          await pause(100);
          await click('[data-action=program-save]');
          await until('the program', async () => (await get('mixer'))?.settings.program?.endsWith('; reader 7λ'));
          await until('it to be settled', async () => !(await has('[data-action=program-save]')));
          await d.evaluate(`location.hash = '#/apps/quotes'`);
          await until('its page', () => has('[data-app-page=quotes] .apps-color input'));
          await type('.apps-color input', '#0fa');
          await until('the colour', async () => (await get('quotes'))?.settings.color === '#00ffaa');
          await click('[data-back=apps]');
          await click('[data-tile="+"]');
          await until('the form', () => has('.apps-make .ui-input'));
          await type('.apps-make .ui-input', 'Evening Clock');
          await pause(100);
          await click('[data-action=app-make]');
          await until('its page', () => has('[data-app-page=evening-clock]'));
          await click('[data-action=app-remove]');
          await until('it to be gone', async () => !(await get('evening-clock')) && (await has('[data-tile=mixer]')) && !(await has('[data-tile=evening-clock]')));
        });
      }
      const wrong = d.problems();
      if (wrong.length) {
        bad++;
        console.log(`BAD   the dashboard's console: ${wrong.map((p) => p.text).join(' | ')}`);
      }
    }
  }
} finally {
  await chrome.close();
  await hub.stop();
  rmSync(work, { recursive: true, force: true });
}
console.log(bad ? `${bad} went wrong` : 'all good');
process.exit(bad ? 1 : 0);
