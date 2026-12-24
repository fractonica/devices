// The device page in a real browser (design web-device-w1 stage A): a private hub, a headless Chrome that becomes one of
// its devices, and everything the page is for, tried once: pairing by its link, START, every kind of `show`, presses,
// touch, a layout, sound, a reload, a hub restart, a second window, FORGET. Widgets, the clock faces and the page inside
// an app are tried by tools/widget-check.ts. No board, no lab hub, no camera of this
// machine; the camera and the microphone it shows are made up (tools/fake-phone.ts).
//
//   (cd packages/device-page && node node_modules/vite/bin/vite.js build)      # the page the hub serves
//   node --conditions=@fractonica/source tools/device-page-check.ts [--shots <folder>] [--hidden <seconds>]
//
// --shots keeps pictures of the page; --hidden also leaves the page in the background for so long and watches whether it
// stays online (a browser holds back the timers of a page nobody sees, hardest after five minutes).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { encodeMember } from '@fractonica/protocol/gen';

import { startPrivateHub } from '../tests/sim/lib/private-hub.ts';
import { haveChrome, launchChrome } from './chrome.mjs';
import { grayJpeg } from './fake-camera.ts';
import { startFakePhone } from './fake-phone.ts';

const opt = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const shots = opt('shots');
const hiddenS = Number(opt('hidden') ?? 0);
if (!haveChrome()) {
  console.error('no Chrome on this machine (set CHROME=)');
  process.exit(2);
}
if (shots) {
  mkdirSync(shots, { recursive: true });
}

const PHONE = '02cafe000004';
const work = mkdtempSync(join(tmpdir(), 'fr-device-page-'));
const hub = await startPrivateHub();
await hub.api.ok('network_set', { ssid: 'lab-wifi' }); // without one a hub gives no address
await hub.api.ok('device_enroll', { device_id: PHONE, chip: 'esp32c6', profile: 'pad', alias: 'phone' });
const row0 = await hub.api.ok<{ addr: number; net: number; alias_rev: number }>('device_get', { device: 'phone' });
const phone = await startFakePhone({ mac: PHONE, addr: row0.addr, net: row0.net, alias: 'phone', aliasRev: row0.alias_rev, epoch: 21, hub: hub.node });
const chrome = await launchChrome();

type Page = Awaited<ReturnType<typeof chrome.open>>;
const base = () => `http://127.0.0.1:${Number(hub.lines.findLast((l) => l.event === 'listening')!.client_port)}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T> | T, ms = 10_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; ) {
    const v = await Promise.resolve().then(get).catch(() => null);
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > end) {
      throw new Error(`waited ${ms / 1000} s for ${what}`);
    }
    await pause(30);
  }
}
let bad = 0;
async function check(what: string, f: () => Promise<unknown>): Promise<void> {
  const t0 = performance.now();
  try {
    const said = await f();
    console.log(`ok    ${what}${typeof said === 'string' ? `: ${said}` : ''}  (${Math.round(performance.now() - t0)} ms)`);
  } catch (e) {
    bad++;
    console.log(`BAD   ${what}: ${(e as Error).message}`);
    await shot(`bad-${bad}`);
  }
}
const must = (ok: unknown, why: string): void => {
  if (!ok) {
    throw new Error(why);
  }
};

let page: Page;
const at = (expression: string) => page.evaluate(expression);
const html = (name: string) => at(`document.documentElement.dataset.${name} ?? ''`) as Promise<string>;
const shot = async (name: string) => (shots && page ? page.screenshot(join(shots, `${name}.png`)) : undefined);
const show = (input: Record<string, unknown>) => hub.api.ok<Record<string, unknown>>('screen_show', { device: 'kitchen', ...input });
const send = (instance: string, command: string, args: Record<string, unknown> = {}) =>
  hub.api.ok<{ results: { status: string; fields?: Record<string, unknown>; error?: { message?: string } }[] }>('command_send', { selector: 'kitchen', instance, command, args }).then((r) => r.results[0]!);
const prop = async (name: string) => (await hub.api.ok<{ router: { properties: Record<string, unknown> } }>('device_get', { device: 'kitchen' })).router.properties[name];
const presence = async () => (await hub.api.ok<{ presence: string }>('device_get', { device: 'kitchen' })).presence;
/** The page's events of one type (`button.click`), oldest first; a hub's restart begins them anew. */
const events = async (type: string) =>
  (await hub.api.ok<{ events: { type: string; fields?: Record<string, unknown> }[] }>('events_read', { selector: 'kitchen', max_events: 1000 })).events.filter((e) => e.type === type).map((e) => e.fields ?? {});

try {
  const { code } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] });
  page = await chrome.open(`${base()}/device#code=${code}&name=Kitchen`, { width: 1024, height: 700, scale: 1 });

  await check('pairs by the link alone, and the code leaves the address', async () => {
    await until('the device', async () => (await presence()) === 'online');
    await until('the page to know', async () => (await html('node')) === 'online');
    must(!(await at('location.href')).includes('code'), 'the code is still in the address');
    must((await at('document.querySelector(".corner-name").textContent')) === 'kitchen', 'it does not say its name');
  });
  await check('the clock is there, drawn by the core', async () => {
    must(page.ready, 'the core did not load');
    must(((await at('document.querySelectorAll(".clock-ring path").length')) as number) > 12, 'no instrument');
    const text = (await at('document.querySelector(".clock-reading").textContent')) as string;
    must(/η/.test(text), `the reading is ${JSON.stringify(text)}`);
    await shot('clock');
    return text;
  });
  await check('has no sound before a press, and says why not', async () => {
    const r = await send('speaker', 'tone', { freq_hz: 440, ms: 100 });
    must(/busy/i.test(JSON.stringify(r)), JSON.stringify(r));
  });
  await check('START: a press gives it sound, and is no press of the button', async () => {
    const { x, y } = (await at('(() => { const r = document.querySelector(".start").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()')) as { x: number; y: number };
    await page.click(x, y);
    await until('sound', () => at('document.documentElement.hasAttribute("data-sound")'));
    await pause(400);
    must((await events('button.click')).length === 0, 'START was a click');
  });
  await check('a tone', async () => {
    const r = await send('speaker', 'tone', { freq_hz: 660, ms: 400, volume: 5 });
    must(r.status === 'ok', JSON.stringify(r));
    const done = await until('its end', async () => (await events('speaker.play_done')).at(-1));
    must(done.reason === 'done', JSON.stringify(done));
    return `${done.samples} samples, ${done.underruns} gaps`;
  });

  const text = 'Dinner is ready';
  await check('a text, as large as it fits', async () => {
    await show({ what: 'text', value: text, color: 'FFD000', emoji: '🍲' });
    must((await at('document.querySelector(".say").textContent')) === text, 'another text');
    const size = (await at('parseFloat(getComputedStyle(document.querySelector(".piece-text")).fontSize)')) as number;
    must(size > 90, `only ${size} px`);
    must(await at('(() => { const r = document.querySelector(".say-all").getBoundingClientRect(); const w = document.querySelector(".say"); return r.top > 20 && r.bottom < innerHeight - 20 && w.scrollWidth <= w.clientWidth; })()'), 'it does not fit');
    await until('the property', async () => (await prop('screen.shown')) === text);
    await shot('text');
    return `${Math.round(size)} px`;
  });
  await check('a long text, every word whole', async () => {
    await show({ what: 'text', value: 'Take the washing out of the machine before you leave, then water the tomatoes on the balcony. The key is under the third pot.' });
    must(await at('(() => { const r = document.querySelector(".say-all").getBoundingClientRect(); const w = document.querySelector(".say"); return r.top > 20 && r.bottom < innerHeight - 20 && w.scrollWidth <= w.clientWidth; })()'), 'it does not fit');
    await shot('text-long');
  });
  await check('the whole screen is the button, and a finger on it', async () => {
    await page.click(300, 200);
    await until('the press', async () => (await events('button.click')).length === 1);
    await until('the tap', async () => (await events('touch.gesture')).at(-1)?.kind === 'tap');
    const { x, y } = (await events('touch.down')).at(-1)!;
    must(x === 300 && y === 200, `at ${x}, ${y}`);
    await page.drag(200, 300, 700, 310);
    await until('the swipe', async () => (await events('touch.gesture')).at(-1)?.kind === 'swipe_right');
  });
  await check('a picture', async () => {
    const file = join(work, 'porch.jpg');
    writeFileSync(file, grayJpeg(640, 480, (x, y) => ((x + y) * 5) % 256));
    await show({ what: 'image', file });
    must((await at('document.querySelector("img.full").naturalWidth')) === 640, 'it did not load');
    await shot('image');
  });
  await check('what is no picture is refused, and the last one stays', async () => {
    const file = join(work, 'broken.png');
    writeFileSync(file, 'not a picture');
    const why = await show({ what: 'image', file }).then(
      () => null,
      (e: Error) => e.message,
    );
    must(/does not know such a file/.test(why ?? ''), why ?? 'it was taken');
    must((await at('document.querySelector("img.full").naturalWidth')) === 640, 'the picture is gone');
    return why!.slice(0, 100);
  });
  await check('a film', async () => {
    await show({ what: 'video', file: join(import.meta.dirname, '../packages/device-page/public/still.mp4') });
    const t = (await at('document.querySelector("video.full").currentTime')) as number;
    await until('it to run', async () => ((await at('document.querySelector("video.full").currentTime')) as number) > t);
  });
  await check('a sound file, then the clock again', async () => {
    const n = 8000;
    const wav = Buffer.alloc(44 + n * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + n * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(16_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) {
      wav.writeInt16LE(Math.round(900 * Math.sin(i / 3)), 44 + i * 2);
    }
    const file = join(work, 'bell.wav');
    writeFileSync(file, wav);
    await show({ what: 'sound', file });
    must((await html('shows')) === 'sound', 'it does not show');
    await until('the clock', async () => (await html('shows')) === 'clock' && (await prop('screen.showing')) === 'clock');
    const job = await hub.api.ok<{ job_id: string; status: string }>('audio_play', { device: 'kitchen', file, wait_s: 20 });
    must(job.status === 'completed', JSON.stringify(job).slice(0, 300));
  });
  await check('a page of my own, in a closed frame', async () => {
    await show({
      what: 'page',
      html: `<body style="color:#fff;background:#123;font:40px sans-serif"><p id=p>waiting</p><script>
        let s = 'ran'; try { s += parent.localStorage.length } catch { s += ', shut out' } document.getElementById('p').textContent = s;
        try { top.location = 'http://127.0.0.1:1/' } catch {}</script>`,
    });
    await pause(400);
    must((await at('location.pathname')) === '/device', 'it led the page away');
    must((await at('document.querySelector("iframe").getAttribute("sandbox")')) === 'allow-scripts allow-forms', 'another frame');
    must((await at('(() => { try { return document.querySelector("iframe").contentDocument === null; } catch { return true; } })()')) === true, 'the frame is of this origin');
    await shot('page');
  });
  await check('a camera of another device, live', async () => {
    await show({ what: 'view', value: 'phone/back' });
    await until('a picture', () => at('document.querySelector("canvas.full[data-had]")?.width === 720'));
    await shot('view-camera');
  });
  await check('its microphone', async () => {
    await show({ what: 'view', value: 'phone/mic' });
    await until('the level', () => at('/scaleX\\(0\\.[2-9]/.test(document.querySelector(".level-now")?.style.transform ?? "")'));
    await shot('view-mic');
  });
  await check('its values', async () => {
    for (const [name, value] of [['mv', 3990], ['percent', 82]] as const) {
      const e = encodeMember('fr.battery', 'state', name, { [name]: value });
      must(e.ok, 'no state');
      phone.phone.node.state(1, name === 'mv' ? 1 : 2, e.ok ? e.value : new Uint8Array(0));
    }
    await show({ what: 'view', value: 'phone/battery' });
    await until('one', () => at('document.querySelectorAll(".values dd").length > 0'));
    await shot('view-values');
    return ((await at('document.querySelector(".values").innerText')) as string).replace(/\n+/g, ' ').slice(0, 90);
  });
  await check('a layout, as on a board, and its button', async () => {
    const r = await send('screen', 'ui_load', {
      layout: {
        bg: 0x101820,
        widgets: [
          { id: 'title', kind: 'label', x: 40, y: 30, text: 'Lights', font: 2 },
          { id: 'ok', kind: 'button', x: 40, y: 90, w: 200, h: 70, text: 'All off', font: 1, bg: 0x2060c0 },
          { id: 'dim', kind: 'slider', x: 40, y: 190, w: 300, h: 40, value: 30 },
          { id: 'plain', kind: 'bar', x: 40, y: 350, value: 25 },
          { id: 'fan', kind: 'switch', x: 40, y: 250, w: 70, h: 36, value: 1, color: 0x40c080 },
          { id: 'heat', kind: 'arc', x: 400, y: 90, w: 160, h: 160, value: 70, color: 0xff8040 },
          { id: 'tank', kind: 'bar', x: 40, y: 310, w: 300, h: 20, value: 60, color: 0x40a0ff },
        ],
      },
    });
    must(r.status === 'ok' && r.fields?.widgets === 7, JSON.stringify(r));
    await page.click(140, 125);
    await until('its press', async () => (await events('screen.ui')).some((x) => x.id === 'ok' && x.kind === 'clicked'));
    await send('screen', 'text', { x: 400, y: 300, text: 'drawn on top', size: 2, color: 0xffffff });
    await send('screen', 'bitmap', { x: 600, y: 90, w: 8, h: 8, data: 'ff818181818181ff' });
    must((await send('screen', 'ui_set', { id: 'nobody', text: 'x', fields: 1 })).status !== 'ok', 'an unknown widget was set');
    await shot('layout');
  });
  await check('its brightness', async () => {
    await send('screen', 'set_brightness', { level: 128 });
    const o = (await at('parseFloat(document.querySelector(".veil").style.opacity)')) as number;
    must(o > 0.4 && o < 0.6, String(o));
    await send('screen', 'set_brightness', { level: 255 });
  });
  await check('who are you: its name, large', async () => {
    await hub.api.ok('device_identify', { device: 'kitchen' }).catch(() => send('node', 'identify'));
    await until('the name', () => at('!document.querySelector(".who").hidden && document.querySelector(".who").textContent === "kitchen"'));
    await shot('identify');
  });
  await check('another size is told to the hub', async () => {
    await show({ what: 'text', value: 'turned' });
    await page.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 1024, deviceScaleFactor: 1, mobile: false });
    const caps = async () => JSON.stringify(await hub.api.ok('capability_list', { device: 'kitchen' }));
    await until('the new size', async () => /"width":700/.test(await caps()));
    must((await html('shows')) === 'text', 'what was shown is gone');
    await shot('text-upright');
    await show({ what: 'clock' });
    await shot('clock-upright');
  });
  await check('loaded again: the same device, with what it showed', async () => {
    await show({ what: 'text', value: 'still here' });
    const id = (await hub.api.ok<{ device_id: string }>('device_get', { device: 'kitchen' })).device_id;
    await page.send('Page.reload');
    await pause(300);
    await until('the text', () => at('document.querySelector(".say")?.textContent === "still here"'));
    must((await hub.api.ok<{ device_id: string }>('device_get', { device: 'kitchen' })).device_id === id, 'another device');
  });
  await check('the hub restarted: back by itself', async () => {
    await hub.restart();
    const t0 = performance.now();
    await until('it to be back', async () => (await presence()) === 'online', 30_000);
    must((await prop('screen.shown')) === 'still here', 'it shows something else');
    return `${((performance.now() - t0) / 1000).toFixed(1)} s after the hub`;
  });

  const first = page;
  await check('a second window takes over; the first says so, and can take it back', async () => {
    const second = await chrome.open(`${base()}/device`, { width: 800, height: 600, scale: 1 });
    await until('the first to step back', async () => (await first.evaluate('document.documentElement.dataset.node')) === 'elsewhere');
    await shot('elsewhere');
    must((await second.evaluate('document.documentElement.dataset.node')) === 'online', 'the second has it not');
    await first.evaluate('document.querySelector(".notice .plate").click()');
    await until('the second to step back', async () => (await second.evaluate('document.documentElement.dataset.node')) === 'elsewhere');
    await until('the first', async () => (await first.evaluate('document.documentElement.dataset.node')) === 'online');
    if (hiddenS === 0) {
      await second.close();
    }
  });
  if (hiddenS > 0) {
    await check(`in the background for ${hiddenS} s, and never gone`, async () => {
      const state = await first.evaluate('document.visibilityState');
      let gone = 0;
      for (const end = Date.now() + hiddenS * 1000; Date.now() < end; await pause(250)) {
        gone += (await presence()) === 'online' ? 0 : 1;
      }
      must(gone === 0, `away in ${gone} of the looks (the page is ${state})`);
      return `the page is ${state}`;
    });
  }
  await check('its own panel; FORGET takes two presses, and the hub forgets too', async () => {
    await at('document.querySelector(".corner").click()');
    await shot('panel');
    const forget = '[...document.querySelectorAll(".panel button")].find((b) => /FORGET/.test(b.textContent))';
    await at(`${forget}.click()`);
    must((await html('node')) === 'online', 'one press was enough');
    await at(`${forget}.click()`);
    await until('the form', async () => (await html('node')) === 'unpaired' && (await at('!!document.querySelector(".notice form")')));
    await shot('pair-form');
    const { clients } = await hub.api.ok<{ clients: { name: string; revoked?: number }[] }>('client_list', {});
    must(clients.find((c) => c.name === 'Kitchen')?.revoked, 'the hub still has it');
  });
  await check('a wrong code is told in words', async () => {
    await at('(() => { const f = document.querySelector(".notice form"); f.querySelector("[name=code]").value = "ABCD-EFGH"; f.requestSubmit(); })()');
    return (await until('the words', () => at('document.querySelector(".notice .bad").textContent'))) as string;
  });
  await check('nothing wrong in the browser’s console', async () => {
    const wrong = first
      .problems()
      // What this run provokes: the hub that was away, the broken picture, the wrong code, the frame that wanted out.
      .filter((p) => !/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|WebSocket connection|404|401|400|broken|Unsafe attempt|navigat|sandbox/i.test(p.text));
    must(wrong.length === 0, wrong.map((p) => p.text).join('\n'));
  });
} finally {
  await chrome.close();
  await phone.stop().catch(() => {});
  await hub.stop();
  rmSync(work, { recursive: true, force: true });
}
console.log(bad ? `${bad} wrong` : 'all well');
process.exit(bad ? 1 : 0);
