// The device page over the hub's https in a real browser (design web-device-w1 §2-3): from the plain page through the
// browser's warning to the secure one, which is the same device and has a camera and a microphone; then what the hub can
// do with them and what the person's switches and STOP do. A private hub and a headless Chrome whose camera and
// microphone are made up (Chrome's own test picture and beeps): never this machine's.
//
//   (cd packages/device-page && node node_modules/vite/bin/vite.js build)      # the page the hub serves
//   node --conditions=@fractonica/source tools/device-secure-check.ts [--shots <folder>]
//
// `hub.test` and `phone.test` are this machine for that Chrome alone: no address a browser trusts by itself, as a hub's
// is not, and what the page keeps under one the other does not see.

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { startPrivateHub } from '../tests/sim/lib/private-hub.ts';
import { haveChrome, launchChrome } from './chrome.mjs';

const at = process.argv.indexOf('--shots');
const shots = at >= 0 ? process.argv[at + 1] : undefined;
if (!haveChrome()) {
  console.error('no Chrome on this machine (set CHROME=)');
  process.exit(2);
}
if (shots) {
  mkdirSync(shots, { recursive: true });
}

const hub = await startPrivateHub();
await hub.api.ok('network_set', { ssid: 'lab-wifi' });
const chrome = await launchChrome({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--host-resolver-rules=MAP *.test 127.0.0.1'] });
type Page = Awaited<ReturnType<typeof chrome.open>>;
const line = hub.lines.findLast((l) => l.event === 'listening')! as unknown as { client_port: number; client_tls_port: number };
const [plain, secure] = [`http://hub.test:${line.client_port}`, `https://hub.test:${line.client_tls_port}`];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, get: () => Promise<T> | T, ms = 6000): Promise<NonNullable<T>> {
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
let page: Page;
const shot = async (name: string, of = page) => (shots && of ? of.screenshot(join(shots, `${name}.png`)) : undefined);
/** `needed`: without it nothing after it can be right. */
async function check(what: string, f: () => Promise<unknown>, needed = false): Promise<void> {
  const t0 = performance.now();
  try {
    const said = await f();
    console.log(`ok    ${what}${typeof said === 'string' ? `: ${said}` : ''}  (${Math.round(performance.now() - t0)} ms)`);
  } catch (e) {
    bad++;
    console.log(`BAD   ${what}: ${(e as Error).message}`);
    await shot(`bad-${bad}`);
    if (needed) {
      throw new Error('stopped: the rest needs this');
    }
  }
}
const must = (ok: unknown, why: string): void => {
  if (!ok) {
    throw new Error(why);
  }
};
const ask = (expression: string, of = page) => of.evaluate(expression);
const press = (words: string, of = page) =>
  ask(`(() => { const b = [...document.querySelectorAll('button, a.plate')].find((x) => x.offsetParent && x.textContent.startsWith(${JSON.stringify(words)})); b?.click(); return !!b; })()`, of).then((ok) => must(ok, `no button ${words}`));
interface Row {
  device_id: string;
  presence: string;
  router: { properties: Record<string, unknown> };
}
const row = (device = 'kitchen') => hub.api.ok<Row>('device_get', { device });
const prop = async (name: string, device?: string) => (await row(device)).router.properties[name];
const events = async (type: string) =>
  (await hub.api.ok<{ events: { type: string; fields?: Record<string, unknown> }[] }>('events_read', { selector: 'kitchen', max_events: 1000 })).events.filter((e) => e.type === type).map((e) => e.fields ?? {});
const said = (p: Promise<unknown>) =>
  p.then(
    () => '',
    (e: Error) => e.message,
  );
/** A real press of START. */
async function startPage(): Promise<void> {
  const { x, y } = (await ask('(() => { const r = document.querySelector(".start").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()')) as { x: number; y: number };
  await page.click(x, y);
}
const live = () => ask('(() => { const l = document.querySelector(".live"); return l.hidden ? "" : l.innerText.replace(/\\s+/g, " ").trim(); })()') as Promise<string>;
const photo = () => hub.api.ok<{ status: string; result?: Record<string, unknown>; error?: { message: string } }>('capture_take', { device: 'kitchen', take: 'photo', from: 'cam', wait_s: 20 });

try {
  const { code } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] });
  page = await chrome.open(`${plain}/device#code=${code}&name=Kitchen`, { width: 390, height: 844, scale: 2 });
  let id = '';

  await check('the plain page is a device without a camera, and knows the way to one', async () => {
    await until('the device', async () => (await row()).presence === 'online');
    id = (await row()).device_id;
    must(!(await ask('isSecureContext')), 'this browser trusts the plain address: nothing is tested');
    must(!('cam.access' in (await row()).router.properties), 'it says it has a camera');
    await ask('document.querySelector(".corner").click()');
    await shot('plain-panel');
    await press('CAMERA AND MICROPHONE');
    await until('the way', () => ask('/OPEN THE SECURE PAGE/.test(document.querySelector(".panel").textContent)'));
    await shot('plain-way');
  });
  await check('an iPhone is told to take the certificate first', async () => {
    const { code: other } = await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] });
    const phone = await chrome.open(`${plain.replace('hub.', 'phone.')}/device`, { width: 390, height: 844, scale: 2 });
    await phone.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' });
    await phone.send('Page.reload');
    await until('the form', () => ask('document.querySelector("[name=name]")?.value === "iPhone"', phone));
    await ask(`(() => { const f = document.querySelector(".notice form"); f.querySelector("[name=code]").value = ${JSON.stringify(other)}; f.requestSubmit(); })()`, phone);
    await until('it to be a device', () => ask('document.documentElement.dataset.node === "online"', phone));
    await ask('document.querySelector(".corner").click()', phone);
    await press('CAMERA AND MICROPHONE', phone);
    await until('the steps', () => ask('document.querySelectorAll(".panel ol li").length === 4', phone));
    await shot('plain-way-iphone', phone);
    must((await ask('document.querySelector(".panel a").href', phone)) === `${plain.replace('hub.', 'phone.')}/device/hub.crt`, 'another link');
    const crt = await fetch(`http://127.0.0.1:${line.client_port}/device/hub.crt`);
    must(crt.headers.get('content-type') === 'application/x-x509-ca-cert', 'not a certificate');
    await phone.close();
  });
  await check('through the browser’s warning to the secure page, as the same device', async () => {
    await press('OPEN THE SECURE PAGE');
    await until('the warning', async () => ask('!!document.querySelector("#proceed-link")'), 15_000);
    await shot('warning');
    await ask('document.querySelector("#details-button").click()'); // Advanced
    await shot('warning-details');
    await ask('document.querySelector("#proceed-link").click()');
    await until('the secure page', async () => (await ask('location.origin')) === secure && (await ask('document.documentElement.dataset.node')) === 'online', 15_000);
    must(await ask('isSecureContext'), 'it is not secure all the same');
    must(!(await ask('location.href') as string).includes('code'), 'the code is still in the address');
    must((await row()).device_id === id && (await row()).presence === 'online', 'another device');
    const { clients } = await hub.api.ok<{ clients: { name: string; revoked?: number }[] }>('client_list');
    must(clients.filter((c) => c.name === 'Kitchen' && !c.revoked).length === 1, JSON.stringify(clients));
    await until('its switches', () => ask('document.querySelectorAll(".panel:not([hidden]) .switch").length === 2'));
    await shot('secure-panel');
  }, true);
  await check('let past a warning, the browser keeps nothing, and the page offers to be rid of the warning', async () => {
    await press('CLOSE');
    await until('the offer', async () => {
      await ask('document.querySelector(".panel").hidden || document.querySelector(".corner").click(); document.querySelector(".corner").click()');
      return ask('/NO MORE WARNINGS/.test(document.querySelector(".panel").textContent)');
    });
    must((await ask('caches.keys().then((k) => k.length)')) === 0 || (await ask('navigator.serviceWorker.getRegistration("/device").then((r) => !r)')), 'it keeps the page');
    await press('NO MORE WARNINGS');
    must(Number(await ask('document.querySelectorAll(".panel ol li").length')) >= 3, 'no steps');
    await shot('secure-no-warnings');
    await press('CLOSE');
    await ask('document.querySelector(".corner").click()'); // its switches, for what follows
  });
  await check('off until it is switched on there: the hub is told so', async () => {
    must((await prop('cam.access')) === 'off' && (await prop('mic.access')) === 'off', JSON.stringify((await row()).router.properties));
    const why = await photo().then((j) => j.error?.message ?? j.status, (e: Error) => e.message);
    must(/switched off on the device/.test(why), why);
    return why;
  });
  await check('switched on: a photo, and the page says so while it is taken', async () => {
    await press('CAMERA');
    await until('it to be on', async () => (await prop('cam.access')) === 'open');
    await shot('secure-panel-on');
    await press('CLOSE');
    const job = photo();
    const words = await until('the line', live);
    await shot('live-photo');
    const j = await job;
    must(j.status === 'completed', JSON.stringify(j).slice(0, 300));
    must(Number(j.result!.width) >= 640, JSON.stringify(j.result));
    await until('the line to go', async () => !(await live()));
    return `${String(j.result!.width)} × ${String(j.result!.height)}; ${words}`;
  });

  const wall = await chrome.open(`http://127.0.0.1:${line.client_port}/device#code=${(await hub.api.ok<{ code: string }>('pairing_make', { kind: 'browser', scopes: ['node'] })).code}&name=Wall`, { width: 900, height: 600, scale: 1 });
  const wallSays = () => ask('document.querySelector(".view-line")?.textContent ?? ""', wall) as Promise<string>;
  await check('its camera live on another screen', async () => {
    await until('the wall', async () => (await row('wall')).presence === 'online');
    await hub.api.ok('screen_show', { device: 'wall', what: 'view', value: 'kitchen/cam' });
    await until('a picture', () => ask('!!document.querySelector("canvas.full[data-had]")', wall));
    await pause(3000);
    await shot('wall-camera', wall);
    await hub.api.ok('screen_show', { device: 'kitchen', what: 'text', value: 'Dinner is ready' });
    await shot('live-text');
    const fps = Number(await prop('cam.fps_x10')) / 10;
    must(fps > 10 && fps < 35, `${fps} pictures a second`);
    return `${fps} a second, ${Math.round(Number(await prop('cam.last_bytes')) / 1024)} KB each; ${await live()}`;
  });
  await page.send('Page.bringToFront'); // a click on a page behind another waits for seconds
  await check('STOP ends it, and no view brings it back by itself', async () => {
    await press('STOP');
    await until('the end', async () => (await events('cam.stream_ended')).at(-1)?.reason === 'stopped');
    await until('the wall to say so', async () => /STOPPED/.test(await wallSays()));
    await pause(3000);
    must(!(await live()), 'it runs again');
  });
  await check('switched off and on again, the view that waits comes back', async () => {
    await hub.api.ok('screen_show', { device: 'wall', what: 'view', value: 'kitchen/cam' });
    await until('it to run', live);
    await ask('document.querySelector(".corner").click()');
    await press('CAMERA');
    await until('the wall to say so', async () => /SWITCHED OFF/.test(await wallSays()));
    await press('CAMERA');
    await until('it to run', live);
    await press('CLOSE');
    await hub.api.ok('screen_show', { device: 'wall', what: 'clock' });
    await until('it to rest', async () => (await prop('cam.streaming')) === false);
  });
  await check('the microphone needs START once, then records to the sample', async () => {
    await ask('document.querySelector(".corner").click()');
    await press('MICROPHONE');
    await pause(500);
    must((await prop('mic.access')) === 'off', 'it is open without a sound context');
    await press('CLOSE');
    const press0 = performance.now();
    await startPage();
    await until('sound', () => ask('document.documentElement.hasAttribute("data-sound")'), 10_000);
    const sounds = Math.round(performance.now() - press0);
    await until('it to be open', async () => (await prop('mic.access')) === 'open');
    const opens = Math.round(performance.now() - press0);
    const t0 = performance.now();
    const j = await hub.api.ok<{ status: string; result?: { path: string; seconds: number; sample_hz: number; dropped_samples?: number; dbfs?: number } }>('audio_record', { device: 'kitchen', seconds: 3, out: join(hub.home, 'heard.wav'), wait_s: 20 });
    must(j.status === 'completed', JSON.stringify(j).slice(0, 400));
    const t1 = performance.now();
    const wav = readFileSync(j.result!.path);
    const pcm = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
    must(pcm.length === 3 * j.result!.sample_hz, `${pcm.length} samples`);
    const loud = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    must(loud > 1000, `nothing was heard (${loud})`);
    const holes = pcm.filter((v, i) => i > 16 && v === 0 && pcm[i - 1] === 0 && pcm[i - 8] === 0).length;
    const level = await hub.api.ok<{ dbfs: number }>('audio_level', { device: 'kitchen' });
    const [took, looked] = [t1 - t0, performance.now() - t1].map((ms) => (ms / 1000).toFixed(1));
    must(sounds < 2000, `sound ${sounds} ms after START`);
    must(Number(took) < 4.5, `3 seconds took ${took} s`);
    return `${pcm.length} samples at ${j.result!.sample_hz} Hz in ${took} s, loudest ${loud}, ${holes} silent; level ${level.dbfs} dBFS in ${looked} s; sound ${sounds} ms, microphone ${opens} ms after START`;
  });
  await check('both at once: the line names both, and one STOP ends both', async () => {
    const sound = hub.api.ok<{ status: string; result?: { reason?: string } }>('audio_record', { device: 'kitchen', seconds: 20, out: join(hub.home, 'both.wav'), wait_s: 25 });
    await hub.api.ok('screen_show', { device: 'wall', what: 'view', value: 'kitchen/cam' });
    const words = await until('both', async () => /CAMERA.*MICROPHONE/.test(await live()) && live());
    await shot('live-both');
    await press('STOP');
    const j = await sound;
    await until('the line to go', async () => !(await live()));
    await hub.api.ok('screen_show', { device: 'wall', what: 'clock' });
    return `${words}; the recording: ${j.status}, ${String(j.result?.reason)}`;
  });
  await check('a film of three seconds, by a page nobody looks at', async () => {
    const { windowId } = (await page.send('Browser.getWindowForTarget')) as { windowId: number };
    await page.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    const hidden = await ask('document.visibilityState');
    await pause(1500); // a browser holds it back after a moment, not at once
    const film = await hub.api.ok<{ status: string; result?: Record<string, unknown> }>('capture_take', { device: 'kitchen', take: 'video', from: 'cam', length_s: 3, wait_s: 30 });
    must(film.status === 'completed', JSON.stringify(film).slice(0, 400));
    must(Number(film.result!.frames) > 20, `${JSON.stringify(film.result)}, ${JSON.stringify((await events('cam.stream_ended')).at(-1))}`);
    await page.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    return `${hidden} page: ${String(film.result!.frames)} pictures, ${String(film.result!.fps)} a second, ${String(film.result!.duration)} s`;
  });
  await check('a plain http page is refused in words, one of the hub’s own is not', async () => {
    const why = await said(hub.api.ok('screen_show', { device: 'kitchen', what: 'page', value: 'http://example.org/' }));
    must(/secure page/.test(why), why || 'it was taken');
    await hub.api.ok('screen_show', { device: 'kitchen', what: 'page', html: '<h1 style="color:#fff">Lights</h1>' });
    await pause(300);
    return why;
  });
  await check('loaded again: the same device, and its switches as they were', async () => {
    await page.send('Page.reload');
    await pause(500);
    await until('it to be back', () => ask('document.documentElement.dataset.node === "online"'));
    must((await row()).device_id === id, 'another device');
    const now = String(await prop('cam.access'));
    await startPage(); // the hub's own page is on the screen, and a press on that is that page's
    await until('both to be open', async () => (await prop('cam.access')) === 'open' && (await prop('mic.access')) === 'open');
    return `the camera was ${now} before a press`;
  });
  await check('the plain address says where it is now', async () => {
    const old = await chrome.open(`${plain}/device`, { width: 390, height: 844, scale: 2 });
    await until('the words', () => ask('/ON ITS SECURE PAGE/.test(document.querySelector(".notice:not([hidden])")?.textContent ?? "")', old));
    await shot('plain-moved', old);
    must((await row()).presence === 'online', 'it took the device back');
    await old.close();
  });
  await check('nothing wrong in the browser’s console', async () => {
    const wrong = page.problems().filter((p) => !/ERR_CERT|certificate|SSL|404|when fetching the script/i.test(p.text)); // the last: a page let past a warning is not kept
    must(wrong.length === 0, wrong.map((p) => p.text).join('\n'));
  });
} catch (e) {
  bad = bad || 1;
  console.log((e as Error).message);
} finally {
  await chrome.close();
  await hub.stop();
}
console.log(bad ? `${bad} wrong` : 'all well');
process.exit(bad ? 1 : 0);
